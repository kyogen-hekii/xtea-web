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
])(
  'protected or lossy forms visibly refuse even when guest catches: %s',
  (expression, diagnostic) => {
    expect(() =>
      run(`try{${expression};}catch(e){} session.setAttribute('RESULT','unexpected');`),
    ).toThrow(diagnostic);
  },
);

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
