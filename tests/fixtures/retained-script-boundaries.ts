// Throw rather than silently substitute behavior. These changes stay in the
// guest realm; host calls and final serialization should continue normally.
export const poisonGuestIntrinsics = `
(function(){
  function poisoned(){throw Error('guest intrinsic replacement');}
  Array.prototype.includes=poisoned;
  String.prototype.includes=poisoned;
  String.prototype.startsWith=poisoned;
  Object.keys=poisoned;
  Reflect.has=poisoned;
  JSON.stringify=poisoned;
  Function.prototype.call=poisoned;
  Function.prototype.apply=poisoned;
})();
`;

// Fail loudly if an adapter consults a guest protocol for trusted work.
export const poisonGuestProtocols = `
(function(){
  RegExp.prototype[Symbol.split]=function(){throw Error('guest split replacement');};
  RegExp.prototype[Symbol.match]=function(){throw Error('guest match replacement');};
  RegExp.prototype[Symbol.replace]=function(){throw Error('guest replace replacement');};
  Array.prototype[Symbol.iterator]=function(){throw Error('guest iterator replacement');};
})();
`;

// One guest program for the ordinary baseline and all retained entry paths.
export const retainedScriptBoundaries = `
instance.returnMap.put('FIRST', 1)
var n = (1, 2);
instance.returnMap.put('SECOND', 2)
var missing;
if (true) var a = 1; else var b = 2;
if (false) var c = 1; else var d = 2;
label: var labeled = 3;
switch (1) { case 1: var switched = 4; break; default: var skipped = 5; }
for (var ik in {a:1}) var inBare=ik;
for (var bk in {b:1}) { var inBlock=bk; }
for (var iv of [2]) var ofBare=iv;
for (var bv of [3]) { var ofBlock=bv; }
for (var i=4;i<5;i++) var forBare=i;
for (var j=5;j<6;j++) { var forBlock=j; }
instance.returnMap.put('LOOPS',[inBare,inBlock,ofBare,ofBlock,forBare,forBlock].join('/'));
var inspectWrapper = '[typeof arguments, typeof ' + '__' + 'evaluatorSource, typeof ' + '__' + 'reportSource].join("/")';
instance.returnMap.put('GLOBAL_SCOPE', [(0,eval)(inspectWrapper), globalThis.eval(inspectWrapper), Function('return '+inspectWrapper.replace('typeof arguments, ', ''))()].join('|'));
var bridgeNames = ['control','session','table','evaluator','reportCompile','activate','bytesFromWire','newEvaluatorRunner'];
var prefix = '__';
instance.returnMap.put('OWN_INTERNALS', Object.getOwnPropertyNames(globalThis).filter(name=>name.slice(0,prefix.length)===prefix).sort());
instance.returnMap.put('BRIDGES', bridgeNames.map(name=>typeof globalThis[prefix+name]).join('/'));
var nativeEval = globalThis.eval;
instance.returnMap.put('DIRECT_EVAL', eval('n + 1'));
Function('return this')().eval = function(){return 42;};
try { instance.returnMap.put('REPLACED_EVAL', eval('1')); } finally { globalThis.eval = nativeEval; }
// Indirect evaluation creates deletable global var/function properties.
nativeEval('var deleteGlobalVar=1;function deleteGlobalFn(){}');
var deleteResults=[delete deleteGlobalVar, typeof globalThis.deleteGlobalVar, delete deleteGlobalFn, typeof globalThis.deleteGlobalFn];
var referenceFailures=[];
try { deleteGlobalFn(); } catch(error) { referenceFailures.push([error.constructor===ReferenceError,error.message]); }
var keepLocalVar=1;function keepLocalFn(){}
deleteResults.push(delete keepLocalVar, typeof keepLocalVar, delete keepLocalFn, typeof keepLocalFn);
try {
  deleteResults.push(delete eval, typeof globalThis.eval, typeof eval);
  try { eval('0'); } catch(error) { referenceFailures.push([error.constructor===ReferenceError,error.message]); }
} finally { globalThis.eval=nativeEval; }
instance.returnMap.put('DELETES',deleteResults.join('/'));
instance.returnMap.put('DELETED_CALLS',referenceFailures);
function scope(value) { return { kind: typeof new.target, length: arguments.length, value, receiver: this === globalThis }; }
instance.returnMap.put('BOUNDARIES', [n, typeof missing, a, typeof b, typeof c, d, labeled, switched, typeof skipped].join('/'));
instance.returnMap.put('FUNCTION_SCOPE', [scope(1).kind, scope(1).length, new scope(2).kind, new scope(2).value].join('/'));
${poisonGuestIntrinsics}
var dialog=session.getInputDialog(), numeric=dialog.addField('Amount','NUMERIC');
numeric.setValue('-1.25E1');
var map=instance.returnMap.clone();
map.clear(); map.put('amount',numeric.getValue());
instance.returnMap.put('INTRINSIC_CONTROL',[map.get('amount'),map.size(),session.getAttribute('intrinsicControl')]);
`;

export const retainedScriptBoundaryResult = {
  FIRST: 1,
  SECOND: 2,
  INTRINSIC_CONTROL: [-12, 1, null],
  BOUNDARIES: '2/undefined/1/undefined/undefined/2/3/4/undefined',
  FUNCTION_SCOPE: 'undefined/1/function/2',
  LOOPS: 'a/b/2/3/4/5',
  GLOBAL_SCOPE: 'undefined/undefined/undefined|undefined/undefined/undefined|undefined/undefined',
  OWN_INTERNALS: [],
  BRIDGES: 'undefined/undefined/undefined/undefined/undefined/undefined/undefined/undefined',
  DIRECT_EVAL: 3,
  REPLACED_EVAL: 42,
  DELETES: 'true/undefined/true/undefined/false/number/false/function/true/undefined/undefined',
  DELETED_CALLS: [
    [true, "'deleteGlobalFn' is not defined"],
    [true, "'eval' is not defined"],
  ],
};
