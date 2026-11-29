"""Score shortlist ordering against complete references, preserving the five-hit union metric."""
import argparse
import collections
import gzip
import hashlib
import json
import math
import re
import runpy
import sqlite3
import time
from pathlib import Path

import numpy as np

HERE=Path(__file__).resolve().parent
STUDY=runpy.run_path(str(HERE/'passage-reranking.py'))
WORK,BASE,FINAL,BENCH,PRIOR=(STUDY[k] for k in ['WORK','BASE','FINAL','BENCH','PRIOR'])
REPLICATION=['replication','shared-replication']
LAYOUTS=['blocks','pairs20','pairs','semantic']
MODELS=['indexBM25','bm25','literal','tiny','tiny512','bm25+tiny','mini','bm25+mini']
OUT=HERE/'results/2026-11-28-passage-reranking.json.gz'
WORD=re.compile(r'[^\W_]+')


def identifier(cfg):
    return '/'.join(map(str,cfg))


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


def load(scope,capacity=10,directory=WORK):
    suffix='' if capacity==10 else '-'+str(capacity)
    data=PRIOR['zipped'](directory/(scope+'-shortlist'+suffix+'.json.gz'))
    for q in data['questions']:
        q['digest']=sha(q['text'])
        for hits in q['lists'].values():
            for h in hits:
                h[2]=[int(i,16) for i in h[2]]
    return data


class Lexical:
    def __init__(self,documents=None):
        if documents is None:
            # A second lexical control freezes its background before seeing evaluation sources.
            documents=set()
            for path in (WORK/'corpus').glob('*development*/*.json.gz'):
                d=PRIOR['zipped'](path)
                documents.update(d['views'][c['win']]['text'] for c in d['layouts']['blocks'])
        df=collections.Counter()
        total=0
        for doc in documents:
            tokens=WORD.findall(doc.casefold())
            df.update(set(tokens))
            total+=len(tokens)
        n=len(documents)
        self.avg=total/n
        self.idf={t:math.log1p((n-v+.5)/(v+.5)) for t,v in df.items()}
        self.unseen=math.log1p((n+.5)/.5)

    def prepare(self,passages):
        corpus={}
        for h,text in passages.items():
            ts=WORD.findall(text.casefold())
            corpus[h]=(collections.Counter(ts),len(ts))
        return corpus

    def scores(self,query,keys,corpus):
        terms={t:self.idf.get(t,self.unseen) for t in WORD.findall(query.casefold())}
        out=[]
        for key in keys:
            tf,length=corpus[key]
            k=1.2*(.25+.75*length/self.avg)
            out.append(sum(w*2.2*tf[t]/(tf[t]+k) for t,w in terms.items() if t in tf))
        return out


def indexed_lexicons(scope):
    fold=scope.removeprefix('shared-')
    reg=BENCH['LIB']['REG'] if fold!='replication' else json.loads((WORK/'new-data/manifest.json').read_bytes())
    texts=collections.defaultdict(set)
    owner={}
    for key,spec in reg.items():
        if spec['fold']!=fold:
            continue
        for path in (WORK/'corpus'/key).glob('*.json.gz'):
            doc=PRIOR['zipped'](path)
            pool='shared' if scope.startswith('shared-') else key if spec['pool']=='collection' else doc['id']
            owner[doc['id']]=pool
            texts[pool].update(doc['views'][c['win']]['text'] for c in doc['layouts']['blocks'])
    stats={k:Lexical(v) for k,v in texts.items()}
    return {k:stats[v] for k,v in owner.items()}


class Literal:
    def __init__(self,scope):
        fold=scope.removeprefix('shared-')
        directory=WORK/'window-vectors'
        meta=json.loads((directory/(fold+'.json')).read_bytes())
        raw=(directory/(fold+'.f32')).read_bytes()
        assert hashlib.sha256(raw).hexdigest()==meta['vectorHash']
        self.mat=np.frombuffer(raw,dtype='<f4').reshape(-1,1536)
        self.norm=np.linalg.norm(self.mat,axis=1)
        self.ids={h:i for i,h in enumerate(meta['keys'])}
        self.queries={}
        for path in (WORK/'corpus').glob('*'+fold+'*/*.json.gz'):
            doc=PRIOR['zipped'](path)
            file=path.with_name(path.name.removesuffix('.json.gz')+'.f32')
            mat=np.memmap(file,dtype='<f4',mode='r').reshape(-1,1536)
            for q in doc['qs']:
                v=np.array(mat[q['v']])
                self.queries[(doc['id'],q['id'])]=v/np.linalg.norm(v)

    def scores(self,q,keys):
        ids=[self.ids[k] for k in keys]
        return (self.mat[ids]@self.queries[tuple(q['id'][1:])])/self.norm[ids]


def evidence(q,hits,views):
    head=views[hits[0][0]]
    first=five=0
    f1=0.
    for j,total in enumerate(q['targets']):
        mask=0
        for h in hits:
            mask |= h[2][j]
        at_one=hits[0][2][j].bit_count()
        first=max(first,int(at_one==total))
        five=max(five,int(mask.bit_count()==total))
        f1=max(f1,2*at_one/(total+head['size']))
    return first,five,f1,head['tokens']


def rank(hits,scores,config):
    model,depth,weight,fusion=config
    n=min(depth,len(hits))
    def calibrated(values):
        a=np.asarray(values[:n])
        if fusion=='scores':
            return (a-a.mean())/max(a.std(),1e-9)
        pos=np.empty(n,dtype=int)
        pos[np.argsort(-a,kind='stable')]=np.arange(1,n+1)
        return 1/(5+pos)
    terms=model.split('+')
    base=calibrated([h[1] for h in hits])
    auxiliary=sum(calibrated(scores[m]) for m in terms)/len(terms)
    order=np.argsort(-((1-weight)*base+weight*auxiliary),kind='stable')
    return [hits[i] for i in order[:5]]


def evaluate(scope,configs,lex,capacity=10,explain=(),directory=WORK):
    data=load(scope,capacity,directory)
    views=data['views']
    methods={m for c in configs for m in c[0].split('+')}
    needed_depth={m:max(c[1] for c in configs if m in c[0].split('+')) for m in methods}
    stems={m:('tiny-512' if m=='tiny512' else m+'-384') for m in methods if m in ['tiny','tiny512','mini']}
    inputs={m:sqlite3.connect(f'file:{(WORK/(stem+"-v1.sqlite")).as_posix()}?mode=ro',uri=True)
            for m,stem in stems.items()}
    words=lex.prepare(data['passages']) if methods.intersection({'bm25','indexBM25'}) else {}
    indexed=indexed_lexicons(scope) if 'indexBM25' in methods else {}
    literal=Literal(scope) if 'literal' in methods else None
    values=collections.defaultdict(list)
    oracle=collections.defaultdict(list)
    examples=collections.defaultdict(list)
    movements=collections.defaultdict(collections.Counter)
    cases=collections.defaultdict(dict)
    questions=[q['id'] for q in data['questions']]
    for q in data['questions']:
        available={views[h[0]]['text'] for hs in q['lists'].values() for h in hs}
        allscores={}
        for model,db in inputs.items():
            by_text={p:s for p,s in db.execute('select p,score from scores where q=?',(q['digest'],))}
            needed={views[h[0]]['text'] for hs in q['lists'].values() for h in hs[:needed_depth[model]]}
            if not needed<=by_text.keys():
                raise ValueError(f'{model} missing predictions for {scope} {q["id"]}')
            allscores[model]=by_text
        keys=list(available)
        if 'bm25' in methods:
            allscores['bm25']=dict(zip(keys,lex.scores(q['text'],keys,words)))
        if indexed:
            allscores['indexBM25']=dict(zip(keys,indexed[q['id'][1]].scores(q['text'],keys,words)))
        if literal:
            allscores['literal']=dict(zip(keys,literal.scores(q,keys)))
        block_shortlist={h[0] for h in q['lists']['blocks'][:10]}
        for layout,hits in q['lists'].items():
            baseline=evidence(q,hits[:5],views)
            values[layout+'@dense'].append(baseline)
            for depth in [5,10]:
                possible=any(any(m.bit_count()==t for m,t in zip(h[2],q['targets'])) for h in hits[:depth])
                oracle[layout+'/'+str(depth)].append(int(possible))
            by_model={m:[u[views[h[0]]['text']] for h in hits[:needed_depth[m]]] for m,u in allscores.items()}
            for cfg in configs:
                name=layout+'@'+identifier(cfg)
                chosen=rank(hits,by_model,cfg)
                result=evidence(q,chosen,views)
                if cfg[1]==5:
                    assert result[1]==baseline[1]
                values[name].append(result)
                if cfg in explain:
                    win=chosen[0][0]
                    origin=hits.index(chosen[0])+1
                    if result[0] and not baseline[0]:
                        kind='gainFrom2to5' if origin<=5 else 'gainFrom6to10'
                    elif baseline[0] and not result[0]:
                        kind='lostFirst'
                    else:
                        kind='keptFirst' if result[0] else 'bothIncomplete'
                    movements[name][kind]+=1
                    if result[0] and win not in block_shortlist:
                        movements[name]['completeFirstOutsideBlocksTopTen']+=1
                    case_key='/'.join([q['id'][0],kind])
                    if kind in ('gainFrom2to5','gainFrom6to10','lostFirst') and case_key not in cases[name]:
                        cases[name][case_key]=dict(question=q['text'],id=q['id'],fromRank=origin,
                            oldSource=views[hits[0][0]]['source'],newSource=views[win]['source'],
                            oldTokens=baseline[3],newTokens=result[3])
                if len(examples[name])<5 and result[0]!=baseline[0]:
                    examples[name].append(dict(question=q['text'],id=q['id'],gain=bool(result[0]),
                        oldSource=views[hits[0][0]]['source'],newSource=views[chosen[0][0]]['source'],
                        fromRank=hits.index(chosen[0])+1,oldTokens=baseline[3],newTokens=result[3]))
    for db in inputs.values():
        db.close()
    domain=BENCH['groups_for'](questions)
    values.update({k+'@dense':v for k,v in data['controls'].items()})
    vals={k:np.asarray(v) for k,v in values.items()}
    rates={k:BENCH['macro'](v,domain) for k,v in vals.items()}
    ceiling={k:float(BENCH['macro'](np.asarray(v),domain)) for k,v in oracle.items()}
    pairs={}
    for name in ['pairs','pairs20']:
        if name+'@dense' not in vals:
            continue
        first=vals[name+'@dense'][:,0]-vals['blocks@dense'][:,0]
        changed=sum(q['lists'][name][0][0]!=q['lists']['blocks'][0][0] for q in data['questions'])
        pairs[name]=dict(changedFirst=changed,gainedFirst=int((first>0).sum()),lostFirst=int((first<0).sum()))
    return dict(questions=questions,rates=rates,values=vals,oracle=ceiling,counts=data['counts'],examples=examples,
                pairs=pairs,movements=movements,cases=cases)


def select(models,write):
    configs=[(m,depth,w,fusion) for m in models for depth in [5,10] for w in [.25,.5,.75,1]
             for fusion in ['ranks','scores'] if not(w==1 and fusion=='scores' and '+' not in m)]
    data=evaluate('development',configs,Lexical())
    def average(suffix):
        return float(np.mean([data['rates'][k+'@'+suffix][:2] for k in ['blocks','semantic','pairs']]))
    objective={c:average(identifier(c)) for c in configs}
    def pick(candidates,metric):
        high=max(metric[c] for c in candidates)
        close=[c for c in candidates if metric[c]>=high-.0015]
        return min(close,key=lambda c:(MODELS.index(c[0]),c[1],c[2]!=1,c[3]!='ranks',-metric[c]))
    best=pick(configs,objective)
    individual={m:pick([c for c in configs if c[0]==m],objective) for m in models}
    layouts={k:pick(configs,{c:np.mean(data['rates'][k+'@'+identifier(c)][:2]) for c in configs}) for k in LAYOUTS}
    result=dict(chosen=best,byModel=individual,byLayout=layouts,objective={identifier(k):v for k,v in objective.items()},
                denseObjective=average('dense'),rates={k:v.tolist() for k,v in data['rates'].items()})
    if write:
        (WORK/'rerank-selection.json').write_text(json.dumps(result,indent=2))
    print('Development dense',round(result['denseObjective']*100,2),'nominees',
          {k:(c,round(100*objective[c],2)) for k,c in individual.items()},'overall',best,flush=True)
    return result


def comparisons(folds,datasets,blend,full=None,cheap=None,extra_refs=()):
    scores={k:blend({f:d['rates'][k] for f,d in datasets.items()}) for k in datasets[folds[0]]['rates']}
    oracle={k:blend({f:d['oracle'][k] for f,d in datasets.items()}) for k in datasets[folds[0]]['oracle']}
    weights={f:PRIOR['bootstrap_weights'](d['questions'],BENCH['groups_for'](d['questions'])) for f,d in datasets.items()}
    rng=np.random.default_rng(130187)
    for fold in ['fresh','holdout']:
        if fold in weights:
            perm=rng.permutation(3000)
            for f in [fold,'shared-'+fold]:
                weights[f]=weights[f][perm]
    pairs={}
    for name in scores:
        layout,mode=name.split('@')
        refs={layout+'@dense','blocks@dense'}
        if layout in LAYOUTS:
            refs.add('blocks@'+mode)
            refs.update(layout+'@'+m for m in extra_refs)
            if full and mode in ('conditional',identifier(full)):
                refs.update([layout+'@'+identifier(full),layout+'@'+identifier(cheap)])
        for ref in sorted(refs-{name}):
            diff={f:d['values'][name]-d['values'][ref] for f,d in datasets.items()}
            draws=blend({f:weights[f]@v for f,v in diff.items()})
            interval=(np.quantile(draws,[.025,.975],axis=0).T*np.array([100,100,100,1])[:,None]).tolist()
            pairs[name+' minus '+ref]=interval
    return dict(rates={k:v.tolist() for k,v in scores.items()},paired95=pairs,oracle=oracle)


def lexical_latency():
    scope='shared-holdout'
    data=load(scope)
    stats=indexed_lexicons(scope)
    first=next(iter(stats.values()))
    prepared=first.prepare(data['passages'])
    groups=collections.defaultdict(list)
    for q in data['questions']:
        groups[q['id'][0]].append(q)
    rng=np.random.default_rng(58431)
    cases=[g[i] for g in groups.values() for i in rng.choice(len(g),size=min(12,len(g)),replace=False)]
    result={}
    for depth in [5,10]:
        samples={'storedTermCounts':[],'tokenizeOnQuery':[]}
        for q in [cases[0],*cases]:
            hits=q['lists']['blocks'][:depth]
            assert len(hits)==depth
            keys=[data['views'][h[0]]['text'] for h in hits]
            stats_q=stats[q['id'][1]]
            for policy,times in samples.items():
                start=time.perf_counter()
                for _ in range(5):
                    counts=prepared if policy=='storedTermCounts' else stats_q.prepare({k:data['passages'][k] for k in keys})
                    scores=stats_q.scores(q['text'],keys,counts)
                    rank(hits,{'indexBM25':scores},('indexBM25',depth,.5,'ranks'))
                times.append(200*(time.perf_counter()-start))
        result[depth]={k:dict(medianMs=float(np.median(v[1:])),p95Ms=float(np.quantile(v[1:],.95)),
                                questions=len(cases)) for k,v in samples.items()}
    (WORK/'lexical-latency.json').write_text(json.dumps(result,indent=2))
    print(result,flush=True)


def gate_features(scope,cheap,lex):
    data=load(scope)
    indexed=indexed_lexicons(scope)
    counts=lex.prepare(data['passages'])
    features={layout:[] for layout in LAYOUTS}
    for q in data['questions']:
        stats=indexed[q['id'][1]]
        for layout,hits in q['lists'].items():
            keys=[data['views'][h[0]]['text'] for h in hits[:cheap[1]]]
            terms=stats.scores(q['text'],keys,counts)
            proposed=rank(hits,{'indexBM25':terms},cheap)
            disagree=proposed[0][0]!=hits[0][0]
            if len(terms)<2:
                gap=float('inf')
            else:
                def standard(a):
                    a=np.asarray(a)
                    return (a-a.mean())/max(a.std(),1e-9)
                score=standard(terms)+standard([h[1] for h in hits[:len(keys)]])
                best=np.sort(score)[-2:]
                gap=float(best[1]-best[0])/2
            features[layout].append((disagree,gap))
    return {k:np.array(v) for k,v in features.items()}


def gate_masks(features,policy):
    name,threshold=policy
    if name=='always':
        return np.ones(len(features),dtype=bool)
    if name=='disagree':
        return features[:,0].astype(bool)
    return features[:,1]<=threshold


def apply_gate(d,features,policy,cheap,full):
    groups=BENCH['groups_for'](d['questions'])
    use={}
    for layout in LAYOUTS:
        mask=gate_masks(features[layout],policy)
        rows=np.where(mask[:,None],d['values'][layout+'@'+identifier(full)],d['values'][layout+'@'+identifier(cheap)])
        key=layout+'@conditional'
        d['values'][key]=rows
        d['rates'][key]=BENCH['macro'](rows,groups)
        use[layout]=dict(queryShare=float(mask.mean()),domainBalanced=float(BENCH['macro'](mask,groups)))
    return use


def select_gate(chosen):
    cheap,full=tuple(chosen['byModel']['indexBM25']),tuple(chosen['chosen'])
    lex=Lexical()
    d=evaluate('development',[cheap,full],lex)
    features=gate_features('development',cheap,lex)
    primary=['blocks','semantic','pairs']
    gaps=np.concatenate([features[k][:,1] for k in primary])
    policies=[('always',0),('disagree',0)]
    policies.extend(('gap',float(np.quantile(gaps[np.isfinite(gaps)],p))) for p in [.25,.5,.75])
    trials=[]
    for policy in policies:
        use=apply_gate(d,features,policy,cheap,full)
        objective=float(np.mean([d['rates'][k+'@conditional'][:2] for k in primary]))
        trials.append(dict(policy=policy,objective=objective,share=float(np.mean([use[k]['domainBalanced'] for k in primary]))))
    # Give up at most half a point on development for a reduction in neural calls.
    selected=min([t for t in trials if t['objective']>=trials[0]['objective']-.005],key=lambda t:(t['share'],-t['objective']))
    result=dict(cheap=cheap,full=full,chosen=selected,trials=trials)
    (WORK/'conditional-selection.json').write_text(json.dumps(result,indent=2))
    print('Conditional reranking',selected,flush=True)
    return result


def wide_lexical():
    configs=[('indexBM25',d,w,f) for d in [5,10,20,40] for w in [.25,.5,.75,1]
             for f in ['ranks','scores'] if w!=1 or f=='ranks']
    lex=Lexical()
    dev=evaluate('development',configs,lex,40)
    primary=['blocks','semantic','pairs']
    obj={c:float(np.mean([dev['rates'][k+'@'+identifier(c)][:2] for k in primary])) for c in configs}
    close=[c for c in configs if obj[c]>=max(obj.values())-.0015]
    chosen=min(close,key=lambda c:(c[1],c[2]!=1,c[3]!='ranks',-obj[c]))
    checked={chosen,('indexBM25',10,.5,'ranks'),('indexBM25',20,chosen[2],chosen[3]),('indexBM25',40,chosen[2],chosen[3])}
    result=dict(chosen=chosen,development={identifier(c):v for c,v in obj.items()},folds={})
    print('Broader lexical nominee',chosen,round(100*obj[chosen],2),flush=True)
    for scope in [*FINAL['SCOPES'],*REPLICATION]:
        d=evaluate(scope,sorted(checked),lex,40)
        result['folds'][scope]={k:v.tolist() for k,v in d['rates'].items()}
    BASE['pack'](WORK/'wide-lexical.json.gz',result)
    return result


def finalists(chosen):
    best=tuple(chosen['chosen'])
    configs={tuple(c) for c in chosen['byModel'].values()}
    configs.update(tuple(c) for c in chosen['byLayout'].values())
    for depth in [5,10]:
        configs.update([(best[0],depth,best[2],best[3]),(best[0],depth,1,'ranks')])
    if best[0].startswith('bm25+'):
        # Transfer the frozen fusion weights onto term frequencies from the caller's pool.
        configs.add(('indexBM25+'+best[0].split('+')[1],*best[1:]))
        configs.add((best[0].split('+')[1],best[1],best[2]/2,best[3]))
    for model in ['literal','tiny','mini']:
        if model in chosen['byModel']:
            configs.add((model,5,1,'ranks'))
    return sorted(configs)


def report():
    chosen=json.loads((WORK/'rerank-selection.json').read_bytes())
    best=tuple(chosen['chosen'])
    configs=finalists(chosen)
    lex=Lexical()
    all_folds=[*FINAL['SCOPES'],*REPLICATION]
    data={}
    gate_file=WORK/'conditional-selection.json'
    gate=json.loads(gate_file.read_bytes()) if gate_file.exists() else select_gate(chosen)
    assert list(gate['full'])==list(best)
    cheap=tuple(gate['cheap'])
    usage={}
    for scope in all_folds:
        data[scope]=evaluate(scope,configs,lex,explain={cheap,best})
        features=gate_features(scope,cheap,lex)
        usage[scope]=apply_gate(data[scope],features,gate['chosen']['policy'],cheap,best)
        print('Scored',scope,len(data[scope]['questions']),flush=True)
    historical=comparisons(FINAL['SCOPES'],{k:data[k] for k in FINAL['SCOPES']},FINAL['combined'],best,cheap)
    new=comparisons(REPLICATION,{k:data[k] for k in REPLICATION},lambda s:(s['replication']+s['shared-replication'])/2,best,cheap)
    assert data['replication']['questions']==data['shared-replication']['questions']
    prior=PRIOR['zipped'](BASE['RESULT'])
    np.testing.assert_allclose(historical['rates']['blocks@dense'],prior['balanced']['0/0/extend'],atol=1e-10)
    np.testing.assert_allclose(historical['rates']['semantic@dense'],prior['combinedSemantic']['balanced']['extend'],atol=1e-10)
    info={}
    for f,d in data.items():
        groups=BENCH['groups_for'](d['questions'])
        info[f]=dict(questions=d['questions'],counts=d['counts'],oracle=d['oracle'],pairFirstChanges=d['pairs'],
                     rankingChanges=d['movements'],rankingCases=d['cases'],
                     rates={k:v.tolist() for k,v in d['rates'].items()},examples=d['examples'],
                     perDomain={dom:{k:v[ids].mean(axis=0).tolist() for k,v in d['values'].items()} for dom,ids in groups.items()},
                     outcomes={k:v.tolist() for k,v in d['values'].items()})
    result=dict(metrics=['completeFirst','completeAcrossFive','firstEvidenceF1','firstTokens'],
                pairsSelection=json.loads((WORK/'pairs-selection.json').read_bytes()),rerankerSelection=chosen,
                conditionalSelection=gate,conditionalUse=usage,
                wideLexical=PRIOR['zipped'](WORK/'wide-lexical.json.gz'),
                fullPoolLexical=PRIOR['zipped'](WORK/'full-pool-lexical.json.gz'),
                availability=PRIOR['zipped'](WORK/'availability.json.gz'),
                newManifest=json.loads((WORK/'new-data/manifest.json').read_bytes()),folds=info,historical=historical,replication=new)
    BASE['pack'](OUT,result)
    for label,part in [('validation',historical),('replication',new)]:
        print(label)
        for k,rate in part['rates'].items():
            if k.endswith(('dense',identifier(best))):
                print(k,np.round(np.array(rate)*[100,100,100,1],2).tolist(),flush=True)


def record_costs():
    result=PRIOR['zipped'](OUT)
    windows={}
    for fold in ['development','confirmation','fresh','holdout','replication']:
        meta=json.loads((WORK/'window-vectors'/(fold+'.json')).read_bytes())
        windows[fold]={k:meta[k] for k in ['distinctWindows','requested','newTokens']}
    sizes={p.parent.name:p.stat().st_size for p in (WORK/'weights').glob('*/model_qint8_avx512_vnni.onnx')}
    times={m:json.loads((WORK/(m+'-latency.json')).read_bytes()) for m in ['lexical','tiny','mini']}
    full_pool=json.loads((WORK/'full-pool-latency.json').read_bytes())
    result['costs']=dict(windowVectorControl=windows,onnxModelBytes=sizes,warmLatency=times,fullPoolLexical=full_pool)
    result['hybridNeural']=PRIOR['zipped'](WORK/'hybrid-neural.json.gz')
    BASE['pack'](OUT,result)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('command',choices=['select','preview','report','latency','select-gate','wide-lexical','costs'])
    parser.add_argument('models',nargs='*')
    args=parser.parse_args()
    if args.command=='report':
        report()
    elif args.command=='latency':
        lexical_latency()
    elif args.command=='select-gate':
        select_gate(json.loads((WORK/'rerank-selection.json').read_bytes()))
    elif args.command=='wide-lexical':
        wide_lexical()
    elif args.command=='costs':
        record_costs()
    else:
        select(args.models or MODELS,write=args.command=='select')
