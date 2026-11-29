"""Freeze an independent set of sources and question references before evaluating rerankers."""
import collections
import json
import runpy
from pathlib import Path

HERE=Path(__file__).resolve().parent
data=runpy.run_path(str(HERE/'mixture-data.py'))
m=data['m']
old=m.CACHE/'context-mixtures'
hold=m.CACHE/'paragraph-ranking/holdout-data'
manifest={**json.loads((old/'data/manifest.json').read_bytes()),**json.loads((hold/'manifest.json').read_bytes())}
ids,contents,prompts=set(),set(),set()
for key,spec in manifest.items():
    folder=hold if spec['fold']=='holdout' else old/('audited-data' if spec['fold']=='fresh' else 'data')
    for doc in json.loads((folder/(key+'.json')).read_bytes())['docs']:
        ids.add(doc['id'])
        contents.add(m.digest(m.compact(doc['source']).casefold().encode()))
        prompts.update(m.compact(q['text']).casefold() for q in doc['questions'])

m.OUT=m.CACHE/'passage-reranking/new-data'
m.OUT.mkdir(parents=True,exist_ok=True)
m.manifest={}
m.fiction(splits=[('train','replication',20)],exclude=ids)
m.meetings(splits=[('train','replication',10)],exclude=ids)
data['papers'](fold='replication',count=18,exclude=ids)
collections_by_key={k:json.loads((m.OUT/(k+'.json')).read_bytes())['docs'] for k in m.manifest}
owners=collections.defaultdict(set)
for docs in collections_by_key.values():
    for doc in docs:
        fingerprint=m.digest(m.compact(doc['source']).casefold().encode())
        assert doc['id'] not in ids and fingerprint not in contents
        ids.add(doc['id'])
        contents.add(fingerprint)
        for q in doc['questions']:
            owners[m.compact(q['text']).casefold()].add(doc['id'])
for key,docs in collections_by_key.items():
    for doc in docs:
        kept=[]
        for q in doc['questions']:
            prompt=m.compact(q['text']).casefold()
            if q.get('kind')=='section' or prompt in prompts or len(owners[prompt])>1:
                continue
            assert q['references'] and all(ref and all(0<=a<b<=m.units(doc['source']) for a,b in ref) for ref in q['references'])
            kept.append(q)
            prompts.add(prompt)
        doc['questions']=kept
    spec=m.manifest[key]
    m.write(key,spec['domain'],'replication','document',docs,spec['source'])
(m.OUT/'manifest.json').write_text(json.dumps(m.manifest,indent=2),encoding='utf-8')
print({k:(len(docs),sum(len(d['questions']) for d in docs)) for k,docs in collections_by_key.items()})
