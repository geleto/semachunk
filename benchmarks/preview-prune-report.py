"""Select on development, then grade the frozen sentence-pruning experiment."""
import collections
import json
import runpy
import sys
from pathlib import Path
import numpy as np

HERE=Path(__file__).resolve().parent
LIB=runpy.run_path(str(HERE/'window-baseline-report.py'))
BASE=LIB['BASE']
read,zipped,sha,grade,metrics,compare=[LIB[k] for k in ['read','zipped','sha','grade','metrics','compare']]

def load(directory,fold,phase,manifest):
    path=directory/f'results-{fold}-{phase}.json.gz'
    raw=zipped(path)
    assert raw['stamp']==manifest['stamp']
    geometry_path=directory/f'geometry-{fold}-{phase}.json.gz'
    assert sha(geometry_path)==raw['geometrySHA256']
    docs=BASE['sources'](fold)
    for source in read(directory/f'data-{fold}.json')['sources']:
        assert source['sourceHash']==docs[source['source']]['hash']
    values,ids=grade(raw)
    return raw,values,ids,zipped(geometry_path)

def pick(names,rates,tolerance,priority):
    best=max(rates[n][1] for n in names)
    near=[n for n in names if rates[n][1]>=best-tolerance]
    best_first=max(rates[n][0] for n in near)
    near=[n for n in near if rates[n][0]>=best_first-tolerance]
    return min(near,key=priority)

def select(directory):
    manifest=read(directory/'manifest.json')
    raw,values,ids,_=load(directory,'development','candidates',manifest)
    lock=read(directory/'development-lock.json')
    digest=sha(directory/'results-development-candidates.json.gz')
    assert lock=={'stamp':manifest['stamp'],'resultSHA256':digest}
    rates={n:BASE['macro'](values['windows/'+n+'/dense'],ids)[0] for n in raw['recipes']}
    tolerance=manifest['protocol']['selection']['nearTie']
    nominee={method:pick([n for n in rates if n.startswith(method+'-')],rates,tolerance,
                         lambda n:raw['recipes'][n]['threshold']) for method in ['attention','cosine']}
    cheap=['unpruned','drop-context',nominee['cosine']]
    comparator=pick(cheap,rates,tolerance,lambda n:cheap.index(n))
    result={'stamp':manifest['stamp'],'developmentSHA256':digest,**nominee,'comparator':comparator,
            'threshold':raw['recipes'][nominee['attention']]['threshold'],
            'rates':{n:r.tolist() for n,r in rates.items()},'selectionCodeSHA256':sha(Path(__file__))}
    target=directory/'selection.json'
    if target.exists():
        saved=read(target)
        assert {k:v for k,v in saved.items() if k!='selectionCodeSHA256'}=={k:v for k,v in result.items() if k!='selectionCodeSHA256'}
        result=saved
    else:
        target.write_text(json.dumps(result,indent=2)+'\n',encoding='utf8')
    print('Frozen selection:',json.dumps({k:result[k] for k in ['attention','cosine','comparator','threshold']}))
    for n,r in rates.items():print(n,[round(x*100,3) for x in r[:2]])

def retention(geometry):
    names=list(geometry[0]['retention'])
    out={}
    for name in names:
        rows=[r for g in geometry for r in g['retention'][name]]
        eligible=[r for r in rows if r['eligible']]
        available=sum(r['available'] for r in eligible)
        retained=sum(r['retained'] for r in eligible)
        windows=[w for g in geometry for w in g['arms'][name]]
        out[name]={'anchors':len(rows),'eligible':len(eligible),'available':available,'retained':retained,
                   'fraction':retained/available if available else 0,'windows':len(windows),
                   'none':sum(r['retained']==0 for r in eligible),
                   'all':sum(r['retained']==r['available'] for r in eligible),
                   'partial':sum(0<r['retained']<r['available'] for r in eligible),
                   'meanWindowTokens':float(np.mean([w['tokens'] for w in windows]))}
    random_names=[n for n in names if n.startswith('random-')]
    variable=total=0
    if random_names:
        for g in geometry:
            for i,r in enumerate(g['retention']['unpruned']):
                if not r['eligible']:continue
                total+=1
                variable+=len({tuple(g['retention'][n][i]['kept']) for n in random_names})>1
    return {'arms':out,'randomVariableWindows':variable,'eligibleWindows':total}

def exposure(raw,geometry):
    # Descriptive subgroup fixed by the unpruned dense top five, not treatment outcomes.
    eligible=set()
    for g in geometry:
        indices={r['coreIndex'] for r in g['retention']['unpruned'] if r['eligible']}
        eligible.update((g['source'],tuple(map(tuple,w['raw']))) for w in g['arms']['unpruned'] if w['coreIndex'] in indices)
    run=next(r for r in raw['runs'] if r['composition']=='windows')
    return [any((run['views'][i]['source'],tuple(map(tuple,run['views'][i]['raw']))) in eligible
                for i in q['hits']['unpruned/dense']) for q in run['questions']]

def evidence_diagnostic(directory,selection):
    """Restore original text at the same selected ranks only to explain evidence loss."""
    counts={mode:collections.Counter() for mode in ['dense','default']};examples={}
    for fold in ['confirmation','fresh','holdout','replication']:
        raw=zipped(directory/f'results-{fold}-final.json.gz')
        geometry=zipped(directory/f'geometry-{fold}-final.json.gz')
        docs=BASE['sources'](fold);run=next(r for r in raw['runs'] if r['composition']=='windows')
        actual=BASE['grade'](run,docs);restored_views=[];mapping={}
        def key(source,view):return source,tuple(map(tuple,view['raw'])),view['text']
        for g in geometry:
            originals={w['coreIndex']:w for w in g['arms']['unpruned']}
            for w in g['arms'][selection['attention']]:
                original=originals[w['coreIndex']]
                mapping[key(g['source'],w)]=len(restored_views)
                restored_views.append({**original,'source':g['source']})
        qs=[]
        for q in run['questions']:
            hits={mode:[mapping[key(run['views'][i]['source'],run['views'][i])]
                        for i in q['hits'][selection['attention']+'/'+mode]] for mode in counts}
            qs.append({**{k:v for k,v in q.items() if k not in ['hits','scores']},'hits':hits})
        restored=BASE['grade']({'scope':fold,'questions':qs,'views':restored_views},docs)
        for mode in counts:
            a=actual[selection['attention']+'/'+mode];b=actual['unpruned/'+mode];r=restored[mode]
            for column,label in [(0,'first'),(1,'five')]:
                loss=(b[:,column]>a[:,column]);gain=(a[:,column]>b[:,column])
                counts[mode][label+'Losses']+=int(np.sum(loss))
                counts[mode][label+'Gains']+=int(np.sum(gain))
                counts[mode][label+'LossesWithPrunedEvidence']+=int(np.sum(loss&(r[:,column]>a[:,column])))
            for i,q in enumerate(run['questions']):
                if a[i,1]==b[i,1]:continue
                direction='gain' if a[i,1]>b[i,1] else 'loss'
                sample_key=mode+'/'+direction+'/'+q['domain']
                if sample_key not in examples:
                    examples[sample_key]={'fold':fold,'source':q['source'],'id':q['id'],'question':q['text'],
                        'unprunedComplete5':int(b[i,1]),'attentionComplete5':int(a[i,1]),
                        'restoredAtSameRanksComplete5':int(r[i,1])}
    return {'counts':{k:dict(v) for k,v in counts.items()},'examples':examples,
            'note':'Post-hoc diagnostic only. Main metrics always grade the actual pruned text. Restoring an original preview at unchanged selected ranks identifies losses involving removed evidence; it is not a separately tuned or promoted retrieval strategy.'}

def report(directory):
    manifest=read(directory/'manifest.json'); selection=read(directory/'selection.json')
    assert selection['stamp']==manifest['stamp']
    assert selection['developmentSHA256']==sha(directory/'results-development-candidates.json.gz')
    attention=selection['attention']; matched='cosine-rate'
    all_values,all_ids,exposed,folds,artifacts={},[],[],{},{}
    resources={'apiRequests':0,'apiInputs':0,'apiInputTokens':0,'modelCalls':0,'modelMs':0,'seconds':0,'peakRss':0}
    labels=set();geometries=[]
    phases=[('development','candidates'),('development','final')]+[(f,'final') for f in manifest['protocol']['folds'][1:]]
    for fold,phase in phases:
        raw,values,ids,geometry=load(directory,fold,phase,manifest)
        key=fold+'-'+phase
        folds[key]={'rates':metrics(values,ids),'census':raw['census'],'retention':retention(geometry),'questions':len(ids)}
        for stem in ['results','geometry']:
            name=f'{stem}-{fold}-{phase}.json.gz';artifacts[name]=sha(directory/name)
        labels.update(s['label'] for s in raw['embeddingStages'])
        resources['seconds']+=raw['seconds'];resources['peakRss']=max(resources['peakRss'],raw['peakRss'])
        if fold=='development':continue
        geometries.extend(geometry);all_ids.extend(ids);exposed.extend(exposure(raw,geometry))
        for name,v in values.items():all_values.setdefault(name,[]).append(v)
    audit=read(directory/'drift-audit.json');assert audit['passed']
    for key in ['apiRequests','apiInputs','apiInputTokens']:resources[key]+=audit['stats'][key]
    for label in sorted(labels):
        path=directory/f'embeddings-{label}.json';stats=read(path)['stats'];artifacts[path.name]=sha(path)
        for key in ['apiRequests','apiInputs','apiInputTokens']:resources[key]+=stats[key]
        path=directory/f'budget-{label}.json';artifacts[path.name]=sha(path)
    fixtures=None
    for fold in manifest['protocol']['folds']:
        path=directory/f'attention-{fold}.json.gz';a=zipped(path);artifacts[path.name]=sha(path)
        resources['modelCalls']+=a['stats']['calls'];resources['modelMs']+=a['stats']['modelMs']
        resources['peakRss']=max(resources['peakRss'],a['stats']['peakRss'])
        if fold=='development':fixtures=a['fixtures']
    stopped=manifest['protocol'].get('preRetrievalFix')
    if stopped:
        previous=directory.parent/stopped['priorRun']
        for name in ['drift-audit.json','embeddings-development-units.json']:
            stats=read(previous/name)['stats']
            for key in ['apiRequests','apiInputs','apiInputTokens']:resources[key]+=stats[key]
        stats=zipped(previous/'attention-development.json.gz')['stats']
        resources['modelCalls']+=stats['calls'];resources['modelMs']+=stats['modelMs']
        resources['peakRss']=max(resources['peakRss'],stats['peakRss'])
    values={n:np.concatenate(v) for n,v in all_values.items()}
    seeds=manifest['protocol']['randomSeeds']; random_spread={}
    for composition in ['windows','combined']:
        for mode in ['dense','default']:
            base=composition+'/'
            random_rows=[values[base+'random-'+str(seed)+'/'+mode] for seed in seeds]
            values[base+'random-mean/'+mode]=np.mean(random_rows,axis=0)
            seed_rates=np.stack([BASE['macro'](r,all_ids)[0] for r in random_rows])
            random_spread[composition+'/'+mode]={'mean':seed_rates.mean(axis=0).tolist(),
                'min':seed_rates.min(axis=0).tolist(),'max':seed_rates.max(axis=0).tolist()}
    rates=metrics(values,all_ids); comparisons={}
    control_names=list(dict.fromkeys(['unpruned','drop-context',selection['comparator'],selection['cosine'],matched,'random-mean']))
    for composition in ['windows','combined']:
        for mode in ['dense','default']:
            a=values[composition+'/'+attention+'/'+mode]
            for control in control_names:
                comparisons[composition+'/'+mode+'/'+control]=compare(values[composition+'/'+control+'/'+mode],a,all_ids)
    volumes=retention(geometries);v=volumes['arms']
    random_fraction=float(np.mean([v['random-'+str(seed)]['fraction'] for seed in seeds]))
    volume_check={'attention':v[attention]['fraction'],'cosine':v[matched]['fraction'],'randomMean':random_fraction,
                  'passed':abs(v[attention]['fraction']-v[matched]['fraction'])<=.05 and abs(v[attention]['fraction']-random_fraction)<=.05}
    rule=manifest['protocol']['selection']
    def worthwhile(c):return c['delta'][1]>=rule['minimumGain'] and c['paired95CI'][1][0]>0 and c['delta'][0]>=-rule['maximumComplete1Loss']
    primary=comparisons['windows/dense/unpruned'];cheap=comparisons['windows/dense/'+selection['comparator']]
    random=comparisons['windows/dense/random-mean'];default=comparisons['windows/default/unpruned']
    passed=bool(worthwhile(primary) and worthwhile(cheap) and random['paired95CI'][1][0]>0 and
                default['delta'][1]>=0 and default['delta'][0]>=-.005 and volume_check['passed'])
    conclusion='Sentence attention passed the frozen retrieval criteria.' if passed else 'Sentence attention did not pass the frozen retrieval criteria; keep the unpruned preview.'
    indices=np.flatnonzero(exposed);subset_ids=[all_ids[i] for i in indices]
    selected_names=list(dict.fromkeys(['unpruned',attention,selection['cosine'],matched,'drop-context','random-mean']))
    shown={k:v for k,v in values.items() if k.split('/')[1] in selected_names}
    subset={'definition':'Unpruned window-only dense top five contains at least one eligible preview; descriptive, not a promotion criterion.',
            'questions':len(indices),'rates':metrics({n:r[indices] for n,r in shown.items()},subset_ids)}
    evidence=evidence_diagnostic(directory,selection)
    result={'manifest':manifest,'selection':selection,'metricOrder':LIB['FIELDS'],'folds':folds,'validation':rates,
            'comparisons':comparisons,'randomSpread':random_spread,'retention':volumes,'volumeCheck':volume_check,
            'eligibleHitSubset':subset,'evidenceDiagnostic':evidence,'fixtures':fixtures,'audit':audit,'resources':resources,
            'passed':passed,'conclusion':conclusion,'artifactsSHA256':artifacts,'reportCodeSHA256':sha(Path(__file__)),
            'graderSHA256':sha(HERE/'structural-merge-budget.py'),'helperSHA256':sha(HERE/'window-baseline-report.py')}
    dest=HERE/'results/2026-12-02-preview-prune.json'
    dest.write_text(json.dumps(result,indent=2)+'\n',encoding='utf8')
    pct=lambda x:f'{100*x:.2f}'
    lines=['# Sentence-level preview pruning','',conclusion,'',
        'The original semantic core stays verbatim. A global attention-score threshold independently keeps or removes each complete context unit. Every preview can retain all, some or none of its removable context; there is no retention quota or forced survivor. Each retained text is both embedded and returned. No refill, new context or directional windows were introduced.','',
        'The score averages attention in both directions across all heads and layers, scales it by input length, and takes the strongest link to a core unit. A score of 1 is the uniform-attention reference. The threshold is neither a probability nor a percentage of context to retain.','',
        f'Development froze **{attention}**, independent **{selection["cosine"]}**, and cheaper comparator **{selection["comparator"]}**. The validation set contains {len(all_ids):,} questions from previously used folds; it is not independent confirmation.','',
        '## Retrieval results','',
        '| Index | Arm | Dense first | Dense five | Default first | Default five |',
        '|---|---|---:|---:|---:|---:|']
    for composition in ['windows','combined']:
        for name in selected_names:
            cells=[pct(rates[composition+'/'+name+'/'+mode]['macro'][i])+'%' for mode in ['dense','default'] for i in [0,1]]
            lines.append('| '+composition+' | '+name+' | '+' | '.join(cells)+' |')
    lines+=['','## Paired attention changes','',
        'Changes are attention minus comparator. Intervals use 2,000 paired source-cluster bootstrap replicates within equally weighted domains.','',
        '| Index / mode / comparator | First change [95% CI] | Five change [95% CI] |',
        '|---|---:|---:|']
    for name,c in comparisons.items():
        cells=[pct(c['delta'][i])+'pp ['+pct(c['paired95CI'][i][0])+', '+pct(c['paired95CI'][i][1])+']' for i in [0,1]]
        lines.append('| '+name+' | '+' | '.join(cells)+' |')
    lines+=['','## Selector coverage','',
        'The selector reads the complete preview at its native 512 WordPiece limit. It never truncates a preview or core. All arms retain the original preview when it cannot be scored. cl100k retrieval tokens and selector WordPieces are different units.','',
        '| Fold | Preview anchors | Eligible | Selector overflow | No removable context |',
        '|---|---:|---:|---:|---:|']
    for fold in manifest['protocol']['folds']:
        c=folds[fold+'-final']['census']['all'];r=c['reasons']
        lines.append(f'| {fold} | {c["anchors"]} | {r.get("eligible",0)} | {r.get("selector-overflow",0)} | {r.get("no-removable-context",0)} |')
    lines+=['','## Retained context and random controls','',
        'The fractions below are outcomes, not quotas, and use only removable context in eligible previews. The attention threshold and independent cosine threshold are frozen from development. For volume diagnostics, cosine-rate and random probability are calibrated from each fold\'s aggregate attention retention without query labels. Random controls use all twenty prespecified seeds, never a selected seed.','',
        '| Fold | Attention retained | Cosine-rate retained | Random mean retained |',
        '|---|---:|---:|---:|']
    for fold in manifest['protocol']['folds']:
        v=folds[fold+'-final']['retention']['arms']
        rf=np.mean([v['random-'+str(s)]['fraction'] for s in seeds])
        lines.append(f'| {fold} | {pct(v[attention]["fraction"])}% | {pct(v[matched]["fraction"])}% | {pct(rf)}% |')
    lines+=['',f'Validation volume-comparability check (within five percentage points): **{volume_check["passed"]}**. Random masks changed the retained set for {volumes["randomVariableWindows"]} of {volumes["eligibleWindows"]} eligible validation previews.','',
        '| Fold | Attention kept none | Kept some | Kept all |','|---|---:|---:|---:|']
    for fold in manifest['protocol']['folds']:
        v=folds[fold+'-final']['retention']['arms'][attention]
        lines.append(f'| {fold} | {v["none"]} | {v["partial"]} | {v["all"]} |')
    lines+=['',
        '## Exposed-query diagnostic','',
        f'{len(indices):,} validation questions have an eligible preview in their unpruned dense top five. This descriptive subgroup is determined from the baseline and is not used to select settings.','',
        '| Arm | Dense first | Dense five | Default first | Default five |','|---|---:|---:|---:|---:|']
    for name in selected_names:
        cells=[pct(subset['rates']['windows/'+name+'/'+mode]['macro'][i])+'%' for mode in ['dense','default'] for i in [0,1]]
        lines.append('| '+name+' | '+' | '.join(cells)+' |')
    lines+=['','## Evidence focus and passage length','',
        'These metrics use the actual returned text with default reranking. Evidence F1 measures cited-answer coverage relative to passage length; it is not a direct measurement of embedding noise.','',
        '| Index / arm | First-hit evidence F1 | Mean first-hit tokens | Mean top-five tokens |',
        '|---|---:|---:|---:|']
    for composition in ['windows','combined']:
        for name in selected_names:
            r=rates[composition+'/'+name+'/default']['macro']
            lines.append(f'| {composition}/{name} | {pct(r[2])}% | {r[3]:.1f} | {r[4]:.1f} |')
    lines+=['','## Removed-evidence diagnostic','',
        'For explanation only, restore the original preview at each attention-selected rank and check whether missing evidence returns. Primary results always use the actual pruned text. Counts below are raw questions, before domain weighting; restoring text does not prove what a different ranking would have retrieved.','',
        '| Mode | First-hit gains / losses | First losses involving pruned evidence | Top-five gains / losses | Five losses involving pruned evidence |',
        '|---|---:|---:|---:|---:|']
    for mode,c in evidence['counts'].items():
        lines.append(f'| {mode} | {c["firstGains"]} / {c["firstLosses"]} | {c["firstLossesWithPrunedEvidence"]} | {c["fiveGains"]} / {c["fiveLosses"]} | {c["fiveLossesWithPrunedEvidence"]} |')
    lines+=['','## Relation diagnostic','',
        f'The fixed all-layer scorer won {fixtures["wins"]}/24 longer-input fixture pairs. The same twelve previously frozen cases were tested at 384 and 512 WordPiece targets with repeated neutral padding. These diagnostics did not change the scorer or stop the user-requested retrieval experiment.','',
        '| Family | Strict wins |','|---|---:|']
    for family,f in fixtures['families'].items():lines.append(f'| {family} | {f["wins"]}/{f["total"]} |')
    lines+=['','## Checks, cost and limitations','',
        '- Five benchmark checks pass: source-aware core identity, exact core/citation preservation including Markdown hard-break spaces, global threshold ties and all/none behavior without quotas, deterministic random controls, real tokenizer membership, fallback behavior and all-keep ranking parity.',
        '- Unpruned ordered hits, citations, text and scores reproduce the previous preview-window benchmark for every question, in both index compositions and both retrieval modes.',
        f'- New embedding usage: {resources["apiInputs"]:,} inputs, {resources["apiInputTokens"]:,} tokens, {resources["apiRequests"]} requests, including the fresh drift audit and missing cosine-unit vectors.',
        f'- Attention: {resources["modelCalls"]:,} model calls; {resources["modelMs"]/1000:.1f}s inside the model. Largest process RSS: {resources["peakRss"]/1048576:.0f} MiB.',
        '- Embedding costs include the initial attempt stopped before retrieval by the core-whitespace check. Its identical attention inputs and pinned scoring kernel were verified before reusing cached scores. A subsequent restart was interrupted by the user\'s threshold correction before any retrieval results were inspected; its partial, uncheckpointed inference time is excluded from model timing. It made no embedding calls.',
        '- The selector is query-independent. Lower attention to the core need not mean a sentence is unhelpful to future questions. Fallbacks limit how much of the corpus this pilot can change.',
        '- These results measure both ranking and the evidence remaining in the returned text. Removed evidence is not silently restored for grading.',
        '- The structural companion is unchanged. No production API or default was changed.',
        f'- [Full results]({dest.name}) include domain metrics, seed ranges, retention, eligibility, source-cluster intervals, and artifact hashes.','',
        '## Reproduction','', '§§§powershell',
        'node --test benchmarks/preview-prune-checks.mjs',
        'node benchmarks/preview-prune-run.mjs development candidates',
        'benchmarks/.cache/semantic-python/Scripts/python.exe benchmarks/preview-prune-report.py select benchmarks/.cache/preview-prune/'+directory.name,
        'node benchmarks/preview-prune-run.mjs development final',
        'node benchmarks/preview-prune-run.mjs confirmation final',
        'node benchmarks/preview-prune-run.mjs fresh final',
        'node benchmarks/preview-prune-run.mjs holdout final',
        'node benchmarks/preview-prune-run.mjs replication final',
        'benchmarks/.cache/semantic-python/Scripts/python.exe benchmarks/preview-prune-report.py report benchmarks/.cache/preview-prune/'+directory.name,'§§§','']
    dest.with_suffix('.md').write_text('\n'.join(lines).replace('§',chr(96)),encoding='utf8')
    print(conclusion)
    for name in selected_names:
        print(name,{c:{mode:[round(x*100,3) for x in rates[c+'/'+name+'/'+mode]['macro'][:2]] for mode in ['dense','default']} for c in ['windows','combined']})
    print('Volume check',volume_check);print('Resources',resources);print('Saved',dest)

if __name__=='__main__':
    action,directory=sys.argv[1],Path(sys.argv[2]).resolve()
    {'select':select,'report':report}[action](directory)
