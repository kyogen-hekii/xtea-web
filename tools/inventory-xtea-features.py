"""Read-only source inventory; no Java execution, DB access, or network requests.

Offline: python tools/inventory-xtea-features.py --check
Re-extract: see docs/inventory/README.md. Extraction finds source locations;
it does not prove implementation or behavioral compatibility.
"""
import argparse
import bisect
import collections
import hashlib
import json
from pathlib import Path
import re

REPO = Path(__file__).resolve().parents[1]
OUT = REPO / 'docs/inventory'
PINS = {
    'XeadModeler': ('68f1535b1c5dd80a327dfced37be401ecd3093c9', '1.4.49'),
    'XeadEditor': ('ee19a27609b2749110ec39b62d4540693347fe09', '1.3.34'),
    'XeadDriver': ('6c077773b74c6d7dbcc253835cf8d347e4ffb1ef', '1.3.34'),
}


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def decode(path):
    for enc in ['utf-8-sig', 'cp932']:
        try:
            return path.read_text(encoding=enc), enc
        except UnicodeDecodeError:
            pass
    raise ValueError(f'Unknown encoding: {path.name}')


def pdf_attributes(path, relative):
    import pymupdf
    modeler = relative.startswith('modeler/')
    attr_x = 74.5 if modeler else 99.624
    records, stack = [], []
    pending_type = None
    with pymupdf.open(path) as doc:
        for page in doc:
            words = sorted(page.get_text('words'), key=lambda w: (round(w[1], 0), w[0]))
            notes_y = min([w[1] for w in words if re.fullmatch(r'注\d+', w[4])] or [10000])
            for w in words:
                x, y, _, _, label, *_ = w
                if y >= notes_y:
                    continue
                # Scope switches are printed just before the next Function row.
                if '機能タイプ' in label:
                    line = ''.join(v[4] for v in words if abs(v[1]-y)<2)
                    m = re.search(r'XF\d{3}', line)
                    if m:
                        pending_type = m.group()
                if not re.fullmatch(r'[A-Za-z][A-Za-z0-9]*', label):
                    continue
                if abs(x-attr_x)<1:
                    if stack:
                        records.append({'source':relative, 'page':page.number+1,
                            'scope':'/'.join(s[1] for s in stack), 'attribute':label,
                            'review':'extracted-location; semantics require capability acceptance tests'})
                elif 15<x<attr_x-4 and label not in ['Modeler','Driver']:
                    while stack and stack[-1][0]>=x-1:
                        stack.pop()
                    if label=='Function' and pending_type:
                        label += '['+pending_type+']'
                        pending_type = None
                    stack.append((x,label))
    return records


def extract(source_root, java_root, capabilities):
    from bs4 import BeautifulSoup
    import pymupdf
    original = read_json(REPO/'docs/xtea-help-source-index.json')
    manifest, details, coverage = [], {'xmlAttributes':[], 'documentedApis':[],
        'publicInterfaceCandidates':[], 'sourceAttributeCandidates':[],
        'sourceOptionCandidates':[]}, []
    owners = collections.defaultdict(list)
    for cap in capabilities:
        for src in cap['sources']:
            owners[src].append(cap['id'])
    for component in ['modeler','driver']:
        paths = sorted((source_root/component/'help').glob('*'))
        paths += [source_root/component/'Readme.txt', source_root/component/'Licence.txt']
        if component=='modeler':
            paths += [source_root/'modeler/manualServer/README.txt']
        for path in paths:
            if path.suffix.lower() not in ['.html','.htm','.pdf','.txt']:
                continue
            rel=path.relative_to(source_root).as_posix()
            item={'id':rel, 'sha256':digest(path), 'bytes':path.stat().st_size,
                'kind':path.suffix.lower()[1:], 'baseline':'1.4.50' if component=='modeler' else '1.3.36'}
            if path.suffix.lower()=='.pdf':
                with pymupdf.open(path) as pdf:
                    item['pages']=len(pdf)
                if 'FileFormat' in path.name:
                    details['xmlAttributes'] += pdf_attributes(path,rel)
            else:
                text, item['encoding']=decode(path)
                if path.name in ['Session.HTML','Instance.HTML']:
                    soup=BeautifulSoup(text,'html.parser')
                    for p in soup.find_all(['b','strong']):
                        if p.find_parent(['b','strong']):
                            continue
                        label=' '.join(p.stripped_strings)
                        # Some labels split `session` and `.method` into two bold nodes.
                        if label.strip() in ['session','instance']:
                            following=p.find_next(['b','strong'])
                            if following and ' '.join(following.stripped_strings).startswith('.'):
                                label += ' '.join(following.stripped_strings)
                        label=re.sub(r'\s+', ' ', label).strip().lstrip('―')
                        label=re.sub(r'(session|instance)\s+\.',r'\1.',label)
                        if re.match(r'(?:session\.|instance\.|TableOperator#|TableEvaluator#|[a-z]\w*\()',label):
                            scope='instance' if path.name=='Instance.HTML' else 'session'
                            line=p.sourceline
                            if path.name=='Session.HTML' and not label.startswith('session.'):
                                scope=next((name for lo,hi,name in [(101,130,'ExcelFileOperator'),(132,171,'TextFileOperator'),(265,272,'InputDialog'),(273,355,'InputDialogField'),(357,389,'CheckListDialog')] if lo<=line<=hi),'session')
                            details['documentedApis'].append({'source':rel,'line':line,'scope':scope,'signature':label})
            manifest.append(item)
    for page in original['pages']:
        # A complete routing list, not a claim that every bold phrase is a requirement.
        linked=owners[page['path']]
        kind='capability-source'
        if 'Tutorial' in page['path']:
            kind='walkthrough-cross-check'
            linked=['M01','M10','M22','M27','M37'] if page['path'].startswith('modeler/') else ['E01','R04','R12']
        if not linked:
            raise ValueError('Unassigned manual: '+page['path'])
        coverage.append({'source':page['path'],'classification':kind,'capabilityIds':linked,
            'candidateCount':len(page['sectionCandidates']),
            'sections':[dict(s, disposition='source-location, not a completed feature') for s in page['sectionCandidates']]})
    for prop in ['value','oldValue','valueChanged','color','enabled','editable','valueList','prompter','error','warning']:
        details['documentedApis'].append({'source':'driver/help/Table.HTML','scope':'field',
            'signature':prop,'section':'フィールドプロパティ'})
    for name,(pin,version) in PINS.items():
        folder=java_root/(name+'-'+pin)
        paths=sorted(folder.rglob('*.java'))
        if not paths:
            raise ValueError('Pinned sources missing: '+folder.name)
        for path in paths:
            rel=path.relative_to(folder).as_posix()
            source_id=name+'/'+rel
            text,encoding=decode(path)
            manifest.append({'id':source_id,'sha256':digest(path),'bytes':path.stat().st_size,
                'kind':'java','encoding':encoding,'baseline':version,'commit':pin,
                'url':f'https://github.com/xead/{name}/blob/{pin}/{rel}'})
            # Blank comments while preserving offsets/line numbers; avoid Javadoc examples.
            clean=re.sub(r'/\*.*?\*/|//[^\n]*',lambda m:''.join('\n' if c=='\n' else ' ' for c in m.group()),text,flags=re.S)
            newlines=[m.start() for m in re.finditer('\n',text)]
            def line(offset):
                return bisect.bisect_left(newlines,offset)+1
            for pattern,key in [(r'(?:getAttribute|setAttribute)\(\s*"([^"\n]+)"','sourceAttributeCandidates'),
                (r'"([A-Z][A-Z0-9_]{2,60})"','sourceOptionCandidates')]:
                for m in re.finditer(pattern,clean):
                    details[key].append({'source':source_id,'line':line(m.start()),'name':m.group(1)})
            # Public source methods include implementation-only methods. Keep them explicitly
            # as candidates; only documented APIs / scriptable interfaces define the contract.
            if name=='XeadDriver' and path.stem in ['Session','XFScriptable','XFFieldScriptable','XFColumnScriptable','XFTableOperator','XFTableEvaluator','XFInputDialog','XFInputDialogField','XFCheckListDialog','XFOptionDialog','XFExcelFileOperator','XFTextFileOperator','XFHttpRequest']:
                for m in re.finditer(r'\bpublic\s+(?:(?:static|final|synchronized|abstract)\s+)*(?:[\w<>\[\],.?]+\s+)?\w+\([^;{}]*?\)\s*(?:throws\s+[\w., ]+)?(?=[{;])',clean):
                    details['publicInterfaceCandidates'].append({'source':source_id,'line':line(m.start()),
                        'scope':path.stem,'signature':' '.join(m.group().split()),
                        'review':'scriptable-interface' if path.stem.endswith('Scriptable') else 'public-method candidate, includes internal helpers'})
    # Collapse repeated reads of the same keyword in a file, retaining every line location.
    for key in ['sourceAttributeCandidates','sourceOptionCandidates']:
        grouped=collections.defaultdict(set)
        for d in details[key]:
            grouped[(d['source'],d['name'])].add(d['line'])
        details[key]=[{'source':s,'name':n,'lines':sorted(v)} for (s,n),v in sorted(grouped.items())]
    # Source IDs and facts only: never commit whole manuals or credential-bearing definitions.
    write_json(OUT/'sources.json',{'format':'xtea-source-manifest','version':1,
        'distribution':{'Modeler':'1.4.50','Editor':'1.3.36','Driver':'1.3.36'},
        'publicSourcePins':{k:{'commit':v[0],'version':v[1]} for k,v in PINS.items()},'items':manifest})
    write_json(OUT/'details.json',{'format':'xtea-detail-index','version':1,
        'notice':'Scope index, not implementation claims. XML locations and API labels are not independent feature counts. Source candidates need semantic review against the installed version.',**details})
    write_json(OUT/'manual-coverage.json',{'format':'xtea-manual-routing','version':1,'pages':coverage})


def render(capabilities, details, sources):
    counts=collections.Counter(x['status'] for x in capabilities)
    lines=['# 機能台帳', '', '正本: [capabilities.json](capabilities.json)。生成: `python tools/inventory-xtea-features.py`。', '',
        f"作業単位 {len(capabilities)} 件。一部実装 {counts['partial']}、未実装 {counts['none']}、全受入条件実装済み {counts['implemented']}、互換検証完了 {counts['verified']}。", '',
        'これは工数の均等な単位ではないため、比率を製品完成率に換算しない。部分実装の関連テストは、その行全体の合格証明ではない。', '']
    for area in dict.fromkeys(x['area'] for x in capabilities):
        lines += ['## '+area,'','| ID / 作業 | 現状 | 完了時にできること | 残件 |','| --- | --- | --- | --- |']
        for x in capabilities:
            if x['area']!=area:
                continue
            status='一部' if x['status']=='partial' else '未実装' if x['status']=='none' else x['status']
            lines.append(f"| {x['id']} {x['title']} ({x['workPackage']}) | {status} | {x['acceptance']} | {x['remaining']} |")
        lines+=['']
    lines+=['## 原典と実装の追跡','','JSONの各行に原典相対パス、実装ファイル、関連テストを記録。原典のハッシュ・版・公開ソースURLは [sources.json](sources.json)、ページ/行位置は [details.json](details.json) と [manual-coverage.json](manual-coverage.json) を参照。','']
    features='\n'.join(lines)
    lines=['# 属性・API・原典候補の明細', '',
        '正本は [details.json](details.json)。以下は検索用索引。原本保存は編集・実行対応を意味しない。', '',
        '| 明細種別 | 件数 | 意味 |','| --- | ---: | --- |']
    notes={'xmlAttributes':'PDF中の要素スコープ付き属性。動作・既定値の照合は各作業で行う',
        'documentedApis':'ヘルプのAPI署名・プロパティ。オーバーロードを含む',
        'publicInterfaceCandidates':'Javaの公開メソッド候補。内部ヘルパーを含み、必要API数ではない',
        'sourceAttributeCandidates':'Javaのファイル別XML属性名。全アクセス行・旧形式を含む',
        'sourceOptionCandidates':'ファイル別大文字文字列。SQL・メッセージ等も含む未分類候補'}
    for k,v in notes.items():
        lines.append(f'| {k} | {len(details[k])} | {v} |')
    lines+=['','## XML属性','','| 原典 / ページ | 要素 | 属性 |','| --- | --- | --- |']
    for d in details['xmlAttributes']:
        lines.append(f"| {d['source']} p.{d['page']} | {d['scope']} | {d['attribute']} |")
    lines+=['','## 文書化されたAPI','','| 原典位置 | オブジェクト | 署名 / プロパティ |','| --- | --- | --- |']
    for d in details['documentedApis']:
        sig=d['signature'].replace('|','\\|')
        lines.append(f"| {d['source']}:{d.get('line',d.get('section',''))} | {d['scope']} | {sig} |")
    lines+=['']
    return {'features.md':features, 'details.md':'\n'.join(lines)}


def validate(capabilities, sources, details, coverage):
    ids={x['id'] for x in capabilities}
    assert len(ids)==len(capabilities), 'Duplicate capability ID'
    source_ids={s['id'] for s in sources['items']}
    assert len(source_ids)==len(sources['items']), 'Duplicate source ID'
    for x in capabilities:
        assert x['status'] in ['none','partial','implemented','verified']
        assert re.fullmatch(r'P(?:0[1-9]|1[0-5])',x['workPackage']),x['id']
        assert x['sources'] and x['acceptance'] and x['remaining']
        assert set(x['sources'])<=source_ids, x['id']+' missing source'
        if x['status']=='partial':
            assert x['implementationEvidence'] and x['verification']['relatedTests'],x['id']
        for file in x['implementationEvidence']+x['verification']['relatedTests']:
            assert (REPO/file).is_file(),file
    expected=read_json(REPO/'docs/xtea-help-source-index.json')['pages']
    manifest_by_id={s['id']:s for s in sources['items']}
    for p in expected:
        assert manifest_by_id[p['path']]['sha256']==p['sha256'],'Manual baseline changed: '+p['path']
    assert {p['source'] for p in coverage['pages']}=={p['path'] for p in expected}
    assert sum(p['candidateCount'] for p in coverage['pages'])==sum(len(p['sectionCandidates']) for p in expected)
    for p in coverage['pages']:
        assert p['capabilityIds'] and set(p['capabilityIds'])<=ids
        assert len(p['sections'])==p['candidateCount']
    for key in ['xmlAttributes','documentedApis','publicInterfaceCandidates','sourceAttributeCandidates','sourceOptionCandidates']:
        assert details[key], key+' is empty'
        for d in details[key]:
            assert d['source'] in source_ids,d['source']
    scopes={d['scope'] for d in details['xmlAttributes']}
    for code in ['000','100','110','200','290','300','310','390']:
        assert any('XF'+code in s for s in scopes),'Missing PDF function scope XF'+code
    # Protect against an HTML layout change silently dropping most API labels.
    api_scopes=collections.Counter(d['scope'] for d in details['documentedApis'])
    assert api_scopes['session']>=90 and api_scopes['instance']>=40, 'API extraction incomplete'
    assert api_scopes['field']==10


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-root',type=Path)
    parser.add_argument('--java-root',type=Path)
    parser.add_argument('--check',action='store_true')
    args=parser.parse_args()
    caps=read_json(OUT/'capabilities.json')['items']
    if args.source_root or args.java_root:
        if not args.source_root or not args.java_root or args.check:
            parser.error('Re-extraction requires both roots and cannot use --check')
        # Never write into either original source tree.
        for root in [args.source_root,args.java_root]:
            if OUT.resolve().is_relative_to(root.resolve()):
                parser.error('Output must be outside source roots')
        extract(args.source_root,args.java_root,caps)
    sources=read_json(OUT/'sources.json')
    details=read_json(OUT/'details.json')
    coverage=read_json(OUT/'manual-coverage.json')
    validate(caps,sources,details,coverage)
    rendered=render(caps,details,sources)
    for name,content in rendered.items():
        path=OUT/name
        if args.check:
            assert path.read_text(encoding='utf-8')==content, name+' is stale; regenerate'
        else:
            path.write_text(content,encoding='utf-8')
    print(json.dumps({'capabilities':len(caps),'states':dict(collections.Counter(x['status'] for x in caps)),
        'sourceFiles':len(sources['items']),'manualPages':len(coverage['pages']),
        'detailCounts':{k:len(details[k]) for k in ['xmlAttributes','documentedApis','publicInterfaceCandidates','sourceAttributeCandidates','sourceOptionCandidates']},'check':'pass'},ensure_ascii=False))


if __name__=='__main__':
    main()
