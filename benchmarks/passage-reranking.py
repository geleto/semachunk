"""Tune adjacent pairs on development and export literal, citation-checked top-ten shortlists."""
import collections
import hashlib
import itertools
import json
import runpy
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
BASE = runpy.run_path(str(HERE/'blocks-retrieval.py'))
FINAL, BENCH, PRIOR = (BASE[k] for k in ['FINAL','BENCH','PRIOR'])
WORK = HERE/'.cache/passage-reranking'
SCOPES = ['development',*FINAL['SCOPES']]
REFERENCE = ('edge',.20,'max',.25,0)


def label(config):
    return '/'.join(map(str,config))


def pair_features(doc):
    ix = doc['ix']
    bs, pairs = ix['layouts']['blocks'], ix['joins']
    pos = np.array([p['left'] for p in pairs],dtype=int)
    centers = np.asarray([c['v'] for c in bs],dtype=int)
    edges = np.asarray([p['edge'] for p in pairs],dtype=int).reshape(-1,2)
    vectors = PRIOR['matrix'](doc['file'])
    def cosine(l,r):
        return np.clip(PRIOR['dot_rows'](vectors[l],vectors[r]),-1.,1.)
    core_sim = cosine(centers[pos],centers[pos+1])
    edge_sim = cosine(edges[:,0],edges[:,1])
    local = edge_sim.copy()
    for i,j in enumerate(pos):
        neighbors = [edge_sim[k] for k in [i-1,i+1] if 0<=k<len(pos) and abs(pos[k]-j)==1]
        if neighbors:
            local[i] -= np.mean(neighbors)
        else:
            local[i] = 0.
    orders = {k:np.argsort(v,kind='stable') for k,v in
              [('edge',edge_sim),('core',core_sim),('drop',local),('similar',-edge_sim)]}
    return dict(centers=centers,pos=pos,edges=edges,orders=orders,
                norm=np.sqrt(np.maximum(1e-12,2+2*core_sim)),edgeNorm=np.sqrt(np.maximum(1e-12,2+2*edge_sim)))


def selected(features,method,fraction):
    n=len(features['pos'])
    budget=min(n,max(1,int(fraction*len(features['centers'])+.5)))
    if method=='even':
        return np.floor((np.arange(budget)+.5)*n/max(1,budget)).astype(int)
    return np.sort(features['orders'][method][:budget])


def arrays(pool):
    columns=collections.defaultdict(list)
    bviews, pviews, groups = [], [], []
    for doc,sim,off in zip(pool.docs,pool.sim,pool.offsets):
        f=doc['pairs']
        bs=doc['ix']['layouts']['blocks']
        bc=sim[:,f['centers']]
        para=np.column_stack([sim[:,c['pa']].max(axis=1) if c['pa'] else bc[:,j] for j,c in enumerate(bs)])
        columns['blocks'].append((bc+para)/2)
        pos,edges=f['pos'],f['edges']
        columns['pair'].append((bc[:,pos]+bc[:,pos+1])/f['norm'])
        l,r=sim[:,edges[:,0]],sim[:,edges[:,1]]
        columns['max'].append(np.maximum(l,r))
        columns['both'].append((l+r)/f['edgeNorm'])
        groups.append((len(pviews),f))
        bviews.extend(off+c['win'] for c in bs)
        pviews.extend(off+p['win'] for p in doc['ix']['joins'])
    values={k:np.column_stack(v) for k,v in columns.items()}
    bv,pv=map(lambda v:np.asarray(v,dtype=int),(bviews,pviews))
    owners=np.asarray(pool.owners)
    masks={}
    def offer(config):
        select,share,kind,weight,margin=config
        key=select,share
        if key not in masks:
            ids=np.concatenate([offset+selected(f,*key) for offset,f in groups])
            windows=np.concatenate([bv,pv[ids]])
            order=np.argsort(owners[windows],kind='stable')
            masks[key]=ids,order,windows[order]
        ids,order,shown=masks[key]
        scores=(1-weight)*values['pair'][:,ids]+weight*values[kind][:,ids]-margin
        return np.column_stack([values['blocks'],scores])[:,order],shown
    return (values['blocks'],bv),offer


def semantic_scores(pool):
    b,bv=BENCH['scores_for'](pool,'blocks',['structure'])['structure']
    s,sv=BENCH['scores_for'](pool,'semantic',['structure-near'])['structure-near']
    windows=np.concatenate([bv,sv])
    order=np.argsort(np.asarray(pool.owners)[windows],kind='stable')
    return np.column_stack([b,s])[:,order],windows[order]


def top(pool,scores,views,limit):
    results=[]
    for row in scores:
        hits=[]
        for i in np.argsort(-row,kind='stable'):
            v=int(views[i])
            if any(pool.fraction(min(v,h),max(v,h))>=.75 for h,_ in hits):
                continue
            hits.append((v,float(row[i])))
            if len(hits)==limit:
                break
        results.append(hits)
    return results


def load(scope):
    if scope in ('replication','shared-replication'):
        docs=[]
        registry=json.loads((WORK/'new-data/manifest.json').read_bytes())
        for key,spec in registry.items():
            sources=json.loads((WORK/'new-data'/(key+'.json')).read_bytes())['docs']
            for i,src in enumerate(sources):
                stem=WORK/'corpus'/key/str(i)
                ix=PRIOR['zipped'](stem.with_suffix('.json.gz'))
                o=BENCH['EV'].ordinals(src['source'])
                assert src['id']==ix['id']
                for v in ix['views']:
                    v['ink']=BENCH['EV'].union((o[a],o[b]) for a,b in v['ranges'])
                    v['size']=BENCH['EV'].size(v['ink'])
                    v['length']=BENCH['EV'].size(v['raw'])
                docs.append(dict(id=ix['id'],domain=spec['domain'],ix=ix,o=o,file=stem.with_suffix('.f32')))
        groups=[docs] if scope.startswith('shared-') else [[d] for d in docs]
    else:
        groups,docs=BENCH['load_groups'](scope,WORK/'corpus')
    for doc in docs:
        doc['pairs']=pair_features(doc)
    return groups,docs


def tune():
    configs=[(m,f,k,w,p) for m,f,(k,w),p in itertools.product(
        ['edge','core','drop'],[.05,.10,.20,.35,.50],[('max',0),('max',.25),('max',.5),('both',.25),('both',.5)],[0,.015])]
    groups,docs=load('development')
    qs,observed=[],collections.defaultdict(list)
    for ds in groups:
        if not any(d['ix']['qs'] for d in ds):
            continue
        pool=BENCH['LIB']['Pool'](ds,stream_vectors=True)
        (b,bv),offer=arrays(pool)
        qs.extend((d['domain'],d['id'],q['id']) for d,q in pool.qs)
        for config in [None,*configs]:
            scores,views=(b,bv) if config is None else offer(config)
            hits=PRIOR['top_views'](pool,scores,views)
            observed[config].extend(pool.grade(i,h)[:4] for i,h in enumerate(hits))
        PRIOR['matrix'].cache_clear()
    domains=BENCH['groups_for'](qs)
    rates={c:BENCH['macro'](np.asarray(v),domains) for c,v in observed.items()}
    objective={c:np.mean(rates[c][:2]) for c in configs}
    eligible=[c for c in configs if objective[c]>=max(objective.values())-.0015]
    # A near tie favors fewer candidate passages, then fewer new scoring operations.
    chosen=min(eligible,key=lambda c:(c[1],c[4]!=0,c[3]!=0,c[2]!='max',c[0]=='drop',-objective[c]))
    out=dict(chosen=chosen,documents=len(docs),questions=len(qs),rates={label(c) if c else 'blocks':v.tolist() for c,v in rates.items()})
    (WORK/'pairs-selection.json').write_text(json.dumps(out,indent=2))
    print('Pair nominee',chosen,rates[chosen].tolist(), 'previous',rates[REFERENCE].tolist(),flush=True)


def shortlist(scope,chosen,depth=10,reorder=None,directory=WORK):
    groups,docs=load(scope)
    ci={s:0 for s in ['blocks','semantic','pairs','pairs20']}
    for d in docs:
        nb=len(d['ix']['layouts']['blocks'])
        ci['blocks']+=nb
        ci['semantic']+=nb+len(d['ix']['layouts']['semantic'])
        ci['pairs']+=nb+len(selected(d['pairs'],*chosen[:2]))
        ci['pairs20']+=nb+len(selected(d['pairs'],*REFERENCE[:2]))
    validate=reorder is None and scope in FINAL['SCOPES']
    gold={}
    if validate:
        for k,suf,profile in [('blocks','-verify','0/0/extend'),('semantic','-semantic-verify','extend')]:
            gold[k]=PRIOR['zipped'](BASE['ROOT']/(scope+suf+'.json.gz'))['profiles'][profile]
    qs=[]; catalog=[]; texts={}; intern={}; controls=collections.defaultdict(list)
    for ds in groups:
        if not any(d['ix']['qs'] for d in ds):
            continue
        pool=BENCH['LIB']['Pool'](ds,accept_shared_holdout_citations=scope=='shared-holdout',stream_vectors=True)
        block,offer=arrays(pool)
        configs={'blocks':block,'semantic':semantic_scores(pool),'pairs':offer(chosen),'pairs20':offer(REFERENCE)}
        if reorder:
            configs=reorder(pool,configs)
        rows={k:top(pool,*v,depth) for k,v in configs.items()}
        method,fraction,kind,weight,margin=chosen
        if reorder is None:
            for name,control in [('similar',('similar',fraction,kind,weight,margin)),('even',('even',fraction,kind,weight,margin))]:
                hits=PRIOR['top_views'](pool,*offer(control))
                controls[name].extend(pool.grade(i,h)[:4] for i,h in enumerate(hits))
        def candidate(i,v,score):
            owner=ds[pool.owners[v]]['id']
            key=owner,v-pool.offsets[pool.owners[v]]
            if key not in intern:
                p=pool.views[v]
                digest=hashlib.sha256(p['text'].encode()).hexdigest()
                texts[digest]=p['text']
                intern[key]=len(catalog)
                catalog.append(dict(source=owner,text=digest,tokens=p['tokens'],size=p['size'],raw=p['raw']))
            return [intern[key],score,[format(m,'x') for m in pool.evidence(i,v)]]
        for i,(doc,q) in enumerate(pool.qs):
            r={}
            for k,shown in rows.items():
                hits=shown[i]
                first=tuple(v for v,_ in hits[:5])
                if k in gold:
                    assert BASE['passage_hash'](pool,first)==gold[k][len(qs)],(scope,k,q['id'])
                r[k]=[candidate(i,v,s) for v,s in hits]
            qs.append(dict(id=[doc['domain'],doc['id'],q['id']],text=q['text'],
                           targets=[BENCH['EV'].size(ref) for _,ref in pool.refs[i]],lists=r))
        PRIOR['matrix'].cache_clear()
    if validate:
        assert all(len(vals)==len(qs) for vals in gold.values())
    suffix='' if depth==10 else '-'+str(depth)
    BASE['pack'](directory/(scope+'-shortlist'+suffix+'.json.gz'),dict(questions=qs,passages=texts,views=catalog,counts=ci,controls=controls))
    print(scope,len(qs),'questions;',len(texts),'distinct shortlisted texts',flush=True)


def availability(scope, chosen):
    groups, docs = load(scope)
    shortlist = PRIOR['zipped'](WORK/(scope+'-shortlist.json.gz'))['questions']
    geometry = collections.Counter()
    rows = collections.defaultdict(list)
    questions = []
    for doc in docs:
        ix = doc['ix']
        cores = {c['bare'] for c in ix['layouts']['blocks']}
        windows = {c['win'] for c in ix['layouts']['blocks']}
        geometry['structuralCandidates'] += len(ix['layouts']['blocks'])
        geometry['distinctStructuralWindows'] += len(windows)
        geometry['distinctCombinedWindows'] += len(windows | {c['win'] for c in ix['layouts']['semantic']})
        for c in ix['layouts']['semantic']:
            key = ('sameCore' if c['bare'] in cores else 'newCore') + ('SameWindow' if c['win'] in windows else 'NewWindow')
            geometry[key] += 1
    for ds in groups:
        if not any(d['ix']['qs'] for d in ds):
            continue
        pool = BENCH['LIB']['Pool'](ds, accept_shared_holdout_citations=scope=='shared-holdout', stream_vectors=True)
        types = {}
        for doc, offset in zip(ds, pool.offsets):
            ix = doc['ix']
            bs = {offset+c['win'] for c in ix['layouts']['blocks']}
            local = dict(blocks=bs, semantic=bs | {offset+c['win'] for c in ix['layouts']['semantic']})
            for name, cfg in [('pairs20', REFERENCE), ('pairs', chosen)]:
                local[name] = bs | {offset+ix['joins'][i]['win'] for i in selected(doc['pairs'], *cfg[:2])}
            types[doc['id']] = local
        for i,(doc,q) in enumerate(pool.qs):
            saved = shortlist[len(questions)]
            assert saved['id']==[doc['domain'],doc['id'],q['id']]
            questions.append(saved['id'])
            by_source=collections.defaultdict(list)
            for j,(owner,_) in enumerate(pool.refs[i]):
                by_source[owner].append(j)
            full = {}
            for owner, js in by_source.items():
                all_views=set.union(*types[owner].values())
                full[owner] = {v for v in all_views if any(pool.evidence(i,v)[j].bit_count()==saved['targets'][j] for j in js)}
            for layout, hits in saved['lists'].items():
                first_ten = [any(int(m,16).bit_count()==t for m,t in zip(h[2],saved['targets'])) for h in hits]
                anywhere = any(correct & types[owner][layout] for owner,correct in full.items())
                assert not any(first_ten) or anywhere
                rows[layout].append([anywhere, any(first_ten), any(first_ten[:5]), first_ten[0]])
        PRIOR['matrix'].cache_clear()
    domains=BENCH['groups_for'](questions)
    return dict(geometry=geometry, questions=questions, rates={k:BENCH['macro'](np.array(v),domains).tolist() for k,v in rows.items()},
                inIndex={k:[int(x[0]) for x in v] for k,v in rows.items()})


if __name__=='__main__':
    if sys.argv[1]=='select':
        tune()
    else:
        chosen=tuple(json.loads((WORK/'pairs-selection.json').read_bytes())['chosen'])
        if sys.argv[1]=='wide':
            for scope in [*SCOPES,'replication','shared-replication']:
                shortlist(scope,chosen,40)
        elif sys.argv[1]=='availability':
            scopes=[*FINAL['SCOPES'],'replication','shared-replication']
            folds={s:availability(s,chosen) for s in scopes}
            def summarize(fns,combine):
                return {k:combine({f:np.asarray(folds[f]['rates'][k]) for f in fns}).tolist() for k in folds[fns[0]]['rates']}
            BASE['pack'](WORK/'availability.json.gz',dict(metrics=['anywhere','insideTen','insideFive','first'],
                historical=summarize(FINAL['SCOPES'],FINAL['combined']),
                replication=summarize(scopes[-2:],lambda d:(d['replication']+d['shared-replication'])/2),folds=folds))
        else:
            for scope in SCOPES if sys.argv[1]=='shortlists' else sys.argv[1:]:
                shortlist(scope,chosen)
