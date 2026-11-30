import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { newDocument } from '@xtea/model';
import { bindSession, newRuntimeSession, sessionApi } from './application-session';
import { evaluateLoginScript } from './application-rules';

function run(text: string, options?: { hash?: string }) {
  const db = new DatabaseSync(':memory:');
  try {
    const doc = newDocument('runtime', 'SESSION_DATA_TEST', 'Session API');
    doc.attributes = {
      HashFormat: options?.hash ?? '',
      DatabaseName: 'jdbc:forgotten',
      DatabasePassword: 'old secret',
    };
    doc.editorSystem = {
      format: 1,
      printFonts: [],
      subDBs: [
        {
          id: 'archive',
          attributes: { ID: 'archive', Name: 'jdbc:secret', Password: 'old secret' },
        },
      ],
    };
    const session = newRuntimeSession(db, doc, 1);
    session.user = { ID: 'salt' };
    bindSession(db, session, doc);
    doc.scripts = [{ id: 'test', name: '', event: 'LoginScript', phase: '', attributes: {}, text }];
    evaluateLoginScript(db, doc);
    return sessionApi(db, doc).getAttribute!('RESULT');
  } finally {
    db.close();
  }
}

test('Session XML keeps DOM node identity, descendant order, content and typed empty results', () => {
  expect(
    run(`
    var doc=session.createXmlDocument('親');
    var root=doc.getDocumentElement(), item=session.createXmlNode(doc,'item');
    item.setAttribute('key','a"<&');item.setTextContent('x<&');root.appendChild(item);
    if(session.getXmlNode(doc,'親')!==root || session.getXmlNode(root,'親')!==null || root.getFirstChild()!==item) throw Error('identity');
    var xml=session.parseXmlDocumentToGetString(doc);
    var parsed=session.parseStringToGetXmlDocument('<?xml version="1.0" encoding="Shift_JIS"?><r>前<i>中<![CDATA[&]]></i><group><i>後</i></group></r>','Shift_JIS');
    var list=session.getXmlNodeList(parsed,'i');
    if(list.size()!==2 || list.get(1).getTextContent()!=='後' || list.get(0).getParentNode()!==parsed.getDocumentElement()) throw Error('lookup');
    if(session.parseStringToGetXmlDocument('<broken>')!==null) throw Error('invalid');
    if(session.parseStringToGetXmlDocument('<r>\u{20bb7}</r>', 'UTF-16').documentElement.getTextContent()!=='\u{20bb7}') throw Error('UTF-16');
    session.setAttribute('RESULT',xml+'|'+session.getXmlNodeContent(parsed.documentElement,'i'));
  `),
  ).toBe(
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?><親><item key="a&quot;&lt;&amp;">x&lt;&amp;</item></親>|中&',
  );
});

test('Session JSON constructors, checked reads and Base64 share the signed byte[] carrier', () => {
  expect(
    run(`
    var object=session.createJsonObject('{"rows":[{"test":true}],"nil":null,"__proto__":2}');
    var rows=session.getJsonArray(object,'rows');
    var match=session.getJsonObject(rows,0);
    rows.put(session.createJsonObject().put('a',3));
    var bytes=session.decodeBase64StringToByteArray(' _-AA!');
    if(match!==rows.getJSONObject(0) || !match.getBoolean('test') || !object.isNull('nil') || object.getInt('__proto__')!==2) throw Error('typed JSON');
    if(session.createJsonObject('[]')!==null || session.createJsonArray('{')!==null || session.createJsonObject('{"x":1,"x":2}')!==null) throw Error('invalid JSON');
    try {session.getJsonObject(rows,9);throw Error('not checked');} catch(e){if(e.message==='not checked') throw e;}
    if(!(bytes instanceof NativeByteArray)||bytes[0]!==-1||bytes[1]!==-32||bytes[2]!==0) throw Error('signed byte[]');
    bytes[2]=-1;
    if(session.encodeByteArrayToBase64String([1])!=='' || session.decodeBase64StringToByteArray(42)!==null) throw Error('invalid binary');
    session.setAttribute('RESULT',rows.toString()+'|'+session.encodeByteArrayToBase64String(bytes));
  `),
  ).toBe('[{"test":true},{"a":3}]|/+D/');
});

test('DOM NodeLists stay live while Session list results are snapshots; clone/import preserve ownership', () => {
  expect(
    run(`
    const doc=session.createXmlDocument('r'), root=doc.getDocumentElement();
    const foreign=session.parseStringToGetXmlDocument('<item id="old"><![CDATA[<&]]></item>');
    const original=foreign.getDocumentElement(), item=doc.importNode(original,true);
    if(item===original || item.getOwnerDocument()!==doc || item.getFirstChild().getNodeName()!=='#cdata-section') throw Error('import');
    const children=root.getChildNodes(), descendants=root.getElementsByTagName('item'), snapshot=session.getXmlNodeList(root,'item');
    const comment=doc.createComment('note');
    root.appendChild(item);root.insertBefore(comment,item);
    if(children.getLength()!==2 || descendants.item(0)!==item || snapshot.size()!==0) throw Error('list');
    if(item.getPreviousSibling()!==comment || comment.getNextSibling()!==item || children.item(9)!==null) throw Error('navigation');
    try {root.replaceChild(original,item);throw Error('admitted foreign node');} catch(e){if(e.message==='admitted foreign node') throw e;}
    const copy=item.cloneNode(false);copy.setAttribute('id','new');
    if(root.replaceChild(copy,item)!==item || item.getParentNode()!==null || descendants.item(0)!==copy) throw Error('replace');
    const pi=doc.createProcessingInstruction('demo','value');doc.insertBefore(pi,root);
    if(pi.getTarget()!=='demo' || !doc.hasChildNodes() || !copy.hasAttributes() || root.getLastChild()!==copy) throw Error('DOM');
    session.setAttribute('RESULT',session.parseXmlDocumentToGetString(doc));
  `),
  ).toBe(
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?><?demo value?><r><!--note--><item id="new"/></r>',
  );
});

test('Attr and live NamedNodeMap retain identity, detach ownership, and import safely', () => {
  expect(
    run(`
    const doc=session.parseStringToGetXmlDocument('<r xmlns:p="urn:one" p:a="old"/>'), r=doc.documentElement;
    const attrs=r.getAttributes(), a=attrs.getNamedItemNS('urn:one','a');
    if(attrs!==r.attributes || attrs.getLength()!==2 || a.getNodeType()!==2 || a.getOwnerElement()!==r || a.getParentNode()!==null) throw Error('ownership');
    r.setAttributeNS('urn:one','q:a','next');
    if(attrs.getNamedItem('q:a')!==a || a.getNodeValue()!=='next') throw Error('rename');
    a.setNodeValue('last');
    if(r.getAttributeNS('urn:one','a')!=='last') throw Error('live value');
    const copy=doc.createElement('copy');
    try {copy.setAttributeNode(a);throw Error('not refused');}catch(e){if(e.message==='not refused')throw e;}
    if(attrs.removeNamedItemNS('urn:one','a')!==a || a.getOwnerElement()!==null || attrs.item(1)!==null) throw Error('detach');
    const clone=a.cloneNode(true);copy.setAttributeNodeNS(a);
    if(copy.getAttributes().setNamedItemNS(clone)!==a || a.getOwnerElement()!==null) throw Error('replace');
    const foreign=session.createXmlDocument('foreign'), target=foreign.documentElement;
    try {target.setAttributeNode(clone);throw Error('not refused');}catch(e){if(e.message==='not refused')throw e;}
    target.setAttributeNodeNS(foreign.importNode(clone,false));
    session.setAttribute('RESULT',session.parseXmlDocumentToGetString(foreign));
  `),
  ).toContain('<foreign q:a="last" xmlns:q="urn:one"/>');
});

test('JSON put snapshots a nested Java Map/Collection and keeps JSON access errors typed', () => {
  expect(
    run(`
    const m=new java.util.HashMap(), l=new java.util.ArrayList(), s=new java.util.HashSet();
    const o=session.createJsonObject(), a=session.createJsonArray();
    l.add(null); l.add('日本'); m.put('list',l); m.put('omit',null); s.add('one');
    o.put('map',m); a.put(s); l.add('later');
    try {o.get('missing');throw Error('not typed');}
    catch(e) {if(!(e instanceof org.json.JSONException) || !(e instanceof java.lang.Exception)) throw e;}
    session.setAttribute('RESULT',o.toString()+'|'+a.toString());
  `),
  ).toBe('{"map":{"list":[null,"日本"]}}|[["one"]]');
  expect(() =>
    run(`
    const m=new java.util.HashMap(); m.put('cycle',m);
    try {session.createJsonObject().put('m',m);}catch(e){}
  `),
  ).toThrow(/Cyclic Session JSON collection/);
});

test('Java String encoding, signed bytes and Session digest share the default charset', () => {
  expect(
    run(String.raw`
    const b=value=>session.encodeByteArrayToBase64String(value);
    const std=java.nio.charset.StandardCharsets;
    const require=java.util.Objects;
    let checked=false;
    try {'x'.getBytes('not-a-real-charset');}catch(e){checked=e instanceof java.io.UnsupportedEncodingException && e instanceof java.io.IOException && e instanceof java.lang.Exception;}
    if(!checked || !require.nonNull(std.UTF_8) || require.requireNonNull(std.UTF_8).name()!=='UTF-8') throw Error('interop');
    session.setAttribute('RESULT',[
      b('街'.getBytes()), b('街'.getBytes('sjis')), b('©😀'.getBytes(std.ISO_8859_1)),
      b('A'.getBytes(std.UTF_16)), b('A'.getBytes(std.UTF_16LE)),
      b('\uD800'.getBytes()), session.getDigestedValue('\uD800','MD5')===session.getDigestedValue('?','MD5')
    ].join('|'));
  `),
  ).toBe('6KGX|ilg=|qT8=|/v8AQQ==|QQA=|Pw==|true');
});

test('namespace lookup, live matching, attribute replacement and namespace fixup survive a DOM round trip', () => {
  expect(
    run(`
    let doc=session.parseStringToGetXmlDocument('<r xmlns="urn:r" xmlns:p="urn:one"><p:item p:id="old" id="plain"/></r>');
    const root=doc.getDocumentElement(), list=doc.getElementsByTagNameNS('urn:one','item'), item=list.item(0);
    if(root.lookupNamespaceURI(null)!=='urn:r'||item.getPrefix()!=='p'||item.getLocalName()!=='item'||item.getAttributeNS('urn:one','id')!=='old') throw Error('parsed namespace');
    const next=doc.createElementNS('urn:one','p:item');next.setAttributeNS('urn:two','q:id','first');next.setAttributeNS('urn:two','id','second');
    const child=doc.createElementNS(null,'plain');next.appendChild(child);root.appendChild(next);
    if(list.getLength()!==2||next.hasAttribute('q:id')||next.getAttributeNS('urn:two','id')!=='second') throw Error('mutation');
    const dest=session.createXmlDocument();dest.appendChild(dest.importNode(next,true));
    doc=session.parseStringToGetXmlDocument(session.parseXmlDocumentToGetString(dest));
    if(doc.getDocumentElement().getAttributeNS('urn:two','id')!=='second'||doc.getElementsByTagNameNS(null,'plain').getLength()!==1) throw Error('fixup');
    if(session.parseStringToGetXmlDocument('<q:x/>')!==null) throw Error('unbound prefix');
    session.setAttribute('RESULT',doc.getDocumentElement().getNamespaceURI());
  `),
  ).toBe('urn:one');
});

test('JSON optional getters, checked long and indent overload keep types and identity', () => {
  expect(
    run(`
    const obj=session.createJsonObject('{"long":"9223372036854775807", "nested":{"ok":true},"nil":null}');
    if(String(obj.getLong('long'))!=='9223372036854775807'||obj.optInt('nested',17)!==17||obj.optBoolean('missing')||obj.optString('nil','fallback')!=='fallback'||obj.names().length()!==3) throw Error('optional getters');
    const nested=obj.remove('nested');if(nested===null||!nested.getBoolean('ok')||obj.has('nested')) throw Error('remove');
    nested.putOpt('ignored',null).accumulate('value',1).accumulate('value',2);
    if(nested.optJSONArray('value').remove(0)!==1||nested.getJSONArray('value').getInt(0)!==2) throw Error('accumulate');
    session.setAttribute('RESULT',nested.toString(2));
  `),
  ).toBe('{\n  "ok": true,\n  "value": [2]\n}');
});

test('DOM fragments move as a unit, validate the destination first and preserve namespace ownership', () => {
  expect(
    run(`
    const d=session.createXmlDocument('r'), r=d.documentElement, fragment=d.createDocumentFragment();
    const a=d.createElementNS('urn:test','n:a'), b=d.createElement('b');
    fragment.appendChild(a);fragment.appendChild(b);b.setTextContent('value');
    const children=fragment.getChildNodes();
    if(fragment.getNodeType()!==11||children.getLength()!==2) throw Error('fragment');
    try {d.replaceChild(fragment,r);throw Error('invalid accepted');} catch(e){if(e.message==='invalid accepted')throw e;}
    if(d.documentElement!==r||children.getLength()!==2||a.getParentNode()!==fragment) throw Error('atomicity');
    const placeholder=d.createElement('placeholder');r.appendChild(placeholder);
    if(r.replaceChild(fragment,placeholder)!==placeholder||children.getLength()!==0||r.getFirstChild()!==a||a.getParentNode()!==r) throw Error('move');
    session.setAttribute('RESULT',session.parseXmlDocumentToGetString(d));
  `),
  ).toContain('<r><n:a xmlns:n="urn:test"/><b>value</b></r>');
});

test('org.json joins and projects containers without dropping NULL or exact Long values', () => {
  expect(
    run(`
    const data=session.createJsonObject('{a:9007199254740993,b:null,c:{value:true}}');
    const names=session.createJsonArray('["a","b","missing","c"]');
    const values=data.toJSONArray(names);
    if(values.getJSONObject(3)!==data.getJSONObject('c')||!values.isNull(2)) throw Error('projection');
    if(values.toJSONObject(names).getJSONObject('c')!==data.getJSONObject('c')) throw Error('identity');
    const o=session.createJsonObject().putOnce('q','quoted').append('seq',1).append('seq',2);
    try {o.putOnce('q',42);throw Error('duplicate accepted');}catch(e){if(e.message==='duplicate accepted')throw e;}
    try {o.append('q',42);throw Error('scalar accepted');}catch(e){if(e.message==='scalar accepted')throw e;}
    if(o.get('q')!=='quoted'||o.getJSONArray('seq').join('/')!=='1/2') throw Error('insert');
    session.setAttribute('RESULT',values.join('|'));
  `),
  ).toBe('9007199254740993|null|null|{"value":true}');
});

test('released org.json grammar, checked values and exact Java long versus double conversion', () => {
  expect(
    run(String.raw`
    const obj=session.createJsonObject("{raw key=> 'line\\n\\'quote'; HEX:0xFF, flag:TRUE, data:[, null; false,], decimal:3000000000.0, integer:3000000000, exact:9007199254740993, overflow:9223372036854775808,}");
    const a=session.getJsonArray(obj,'data');
    if(a.length()!==3 || !a.isNull(0) || !a.isNull(1) || a.getBoolean(2)) throw Error('sparse array');
    if(obj.getInt('HEX')!==255 || obj.getInt('decimal')!==2147483647 || obj.getInt('integer')!==-1294967296 || obj.getInt('exact')!==1 || !obj.getBoolean('flag')) throw Error('typed number');
    if(String(obj.get('exact'))!=='9007199254740993' || obj.getString('overflow')!=='9223372036854775808' || !obj.toString().includes('"exact":9007199254740993')) throw Error('precision');
    if(session.createJsonObject('{dup:null,dup:1}')!==null || session.createJsonObject("{x:'illegal\\q'}")!==null) throw Error('invalid forms');
    if(session.createJsonObject('{x:1}ignored suffix').getInt('x')!==1) throw Error('one root');
    session.setAttribute('RESULT',obj.getString('raw key'));
  `),
  ).toBe("line\n'quote");
});

test.each([
  [
    'session.parseStringToGetXmlDocument(\'<!DOCTYPE x SYSTEM "file:///private.xml"><x/>\')',
    /DOCTYPE/,
  ],
  ['session.createJsonObject("{a:0x1.2p3}")', /numeric notation/],
  ['session.parseStringToGetXmlDocument("<root>日本語</root>","Shift_JIS")', /文字コードの宣言/],
  ['session.getSystemProperty("user.home")', /公開対象/],
  ['session.databasePassword', /databasePassword/],
  ['session.getSubDBUser(0)', /getSubDBUser/],
  ['session.getDigestedValue("text",null)', /ダイジェスト/],
  ['session.getDigestedValue("text","MD5",-2147483648,"")', /上限/],
])(
  'protected or lossy forms visibly refuse even when guest catches: %s',
  (expression, diagnostic) => {
    expect(() =>
      run(`try{${expression};}catch(e){} session.setAttribute('RESULT','unexpected');`),
    ).toThrow(diagnostic);
  },
);

test('Session random supports null, omitted and supplementary alphabets; digest aliases and MD2 are portable', () => {
  expect(
    run(`
    for (const value of [session.getRandomString(128), session.getRandomString(127,null), session.getRandomString(65,'X😀')]) {
      if (value.length<65 || /[\\uD800-\\uDFFF]/u.test(value)) throw Error('ill-formed UTF-16');
    }
    if (session.getRandomString(128).length!==128 || session.getRandomString(127,null).length!==127 || session.getRandomString(65,'X😀').length!==65) throw Error('length');
    if(session.getDigestedValue('abc','SHA256')!==session.getDigestedValue('abc','SHA-256')) throw Error('SHA256 alias');
    if(session.getDigestedValue('abc','OID.2.16.840.1.101.3.4.2.6')!==session.getDigestedValue('abc','SHA-512/256')) throw Error('OID alias');
    session.setAttribute('RESULT',[session.getDigestedValue('','MD2'),session.getDigestedValue('abc','OID.1.2.840.113549.2.2'),session.getDigestedValue('abcdefghijklmnopqrstuvwxyz','MD2')].join('|'));
  `),
  ).toBe(
    '8350e5a3e24c153df2275c9f80692773|da853b0d3f88d99b30283a69e6ded6bb|4e8ddff3650292ab5a4108c3aa47940b',
  );
});

test('Session digests are lowercase, expand salted hex, and property view never reads raw DB config', () => {
  expect(
    run(
      `
    var digest=session.getDigestedValue('abc','SHA-256');
    var iterations=session.getDigestedValue('abc','MD5',2,'salt');
    if(iterations!==session.getDigestedValue('abc') || iterations!==session.getDigestedValueForUser('salt','abc')) throw Error('HashFormat');
    if(session.getDigestedValue('abc','not-an-algorithm')!=='' || session.getRandomString(0,'')!=='') throw Error('defaults');
    var r=session.getRandomString(96,'abあ');if(r.length!==96 || /[^abあ]/.test(r)) throw Error('random');
    session.setAttribute('RESULT',[digest,iterations,session.getSystemProperty('file.encoding'),session.databaseName,session.subDBListSize,session.getSubDBName(0)].join('|'));
  `,
      { hash: 'MD5;2;true' },
    ),
  ).toBe(
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad|782653b9eba3263f4aa578e1523a2f72|UTF-8|xtea://database/main|1|xtea://database/sub/archive',
  );
});
