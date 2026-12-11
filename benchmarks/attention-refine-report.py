"""Development-only selection and frozen reused-validation comparisons."""
import json,runpy,sys
from pathlib import Path
import numpy as np
HERE=Path(__file__).resolve().parent
LIB=runpy.run_path(str(HERE/'preview-prune-report.py'))
BASE=LIB['BASE'];read,zipped,sha,load,metrics,compare,retention,pick=[LIB[k] for k in ['read','zipped','sha','load','metrics','compare','retention','pick']]
def freeze(p,value):
    if p.exists():
        # Reporting-only fixes may change this file's digest. Preserve the original
        # selection/code identity, while requiring identical decisions and inputs.
        without_code=lambda v:{k:x for k,x in v.items() if k!='selectionCodeSHA256'}
        assert without_code(read(p))==without_code(value),'Frozen selection changed'
    else:p.write_text(json.dumps(value,indent=2)+'\n',encoding='utf8')
def grid(directory,manifest):
    lock=read(directory/'grid-complete.json');assert lock['stamp']==manifest['stamp']
    values={};ids=None
    for batch in lock['batches']:
        assert sha(directory/batch['path'])==batch['sha256']
        raw,v,q,_=load(directory,'development',batch['label'],manifest)
        if ids is not None:assert q==ids
        ids=q
        for name,rows in v.items():
            if name in values:assert np.array_equal(values[name],rows),name
            else:values[name]=rows
    return lock,values,ids
def choose(names,rates,recipes,tolerance):
    return pick(names,rates,tolerance,lambda n:(recipes[n]['cost'],-int(n=='unpruned'),recipes[n].get('threshold',-1),n))
def select1(directory):
    m=read(directory/'manifest.json');lock,values,ids=grid(directory,m);recipes=lock['recipes'];tol=m['protocol']['selection']['nearTie']
    rates={n:BASE['macro'](values['windows/'+n+'/dense'],ids)[0] for n in recipes}
    families=sorted({r['family'] for r in recipes.values()}-{'control'})
    nominees={family:choose([n for n in recipes if recipes[n]['family']==family],rates,recipes,tol) for family in families}
    best=choose([n for family,n in nominees.items() if family!='guard'],rates,recipes,tol)
    out={'stamp':m['stamp'],'gridSHA256':sha(directory/'grid-complete.json'),'nominees':nominees,'best':best,
        'rates':{n:r.tolist() for n,r in rates.items()},'selectionCodeSHA256':sha(Path(__file__))}
    freeze(directory/'selection-stage1.json',out)
    for family,name in nominees.items():print(family,name,recipes[name],[round(x*100,3) for x in rates[name][:2]])
    print('Best scorer',best)
def select2(directory):
    m=read(directory/'manifest.json');first=read(directory/'selection-stage1.json');lock,values,ids=grid(directory,m)
    raw,v,q,_=load(directory,'development','guards',m);assert q==ids
    recipes={**lock['recipes'],**raw['recipes']};values.update(v)
    rates={n:BASE['macro'](values['windows/'+n+'/dense'],ids)[0] for n in recipes};tol=m['protocol']['selection']['nearTie']
    winner=choose(['best','best-weak','best-structure'],rates,recipes,tol)
    cheap=['unpruned','current','drop','cosine','current-weak','current-structure']
    comparator=choose(cheap,rates,recipes,tol)
    names=list(dict.fromkeys(cheap+list(first['nominees'].values())+['best','best-weak','best-structure']))
    out={'stamp':m['stamp'],'gridSHA256':sha(directory/'grid-complete.json'),
        'guardsSHA256':sha(directory/'results-development-guards.json.gz'),'winner':winner,'comparator':comparator,
        'nominees':first['nominees'],'recipes':{n:recipes[n] for n in names},'rates':{n:rates[n].tolist() for n in names},
        'selectionCodeSHA256':sha(Path(__file__))}
    freeze(directory/'selection.json',out)
    print('Frozen winner',winner,recipes[winner]);print('Cheapest strongest comparator',comparator)
    for n in ['unpruned','current',winner,comparator]:print(n,[round(x*100,3) for x in rates[n][:2]])
def report(directory):
    m=read(directory/'manifest.json');s=read(directory/'selection.json');assert s['stamp']==m['stamp']
    all_values={};ids=[];geometries=[];exposed=[];folds={};artifacts={};stages=set();resources={'apiInputs':0,'apiRequests':0,'apiInputTokens':0,'modelCalls':0,'modelSeconds':0,'featureSeconds':0,'peakRss':0}
    lock,dev_values,dev_ids=grid(directory,m)
    phases=[('development',b['label']) for b in lock['batches']]+[('development','guards')]+[(f,'final') for f in m['protocol']['folds']]
    for fold,phase in phases:
        raw,v,q,g=load(directory,fold,phase,m)
        for stem in ['results','geometry']:
            path=directory/f'{stem}-{fold}-{phase}.json.gz';artifacts[path.name]=sha(path)
        stages.update(x['label'] for x in raw['embeddingStages']);resources['peakRss']=max(resources['peakRss'],raw['peakRss'])
        if phase=='final':folds[fold]={'metrics':metrics(v,q),'retention':retention(g),'census':raw['census']}
        if fold=='development':continue
        ids.extend(q);geometries.extend(g);exposed.extend(LIB['exposure'](raw,g))
        for n,x in v.items():all_values.setdefault(n,[]).append(x)
    values={n:np.concatenate(xs) for n,xs in all_values.items()}
    for label in stages:
        p=directory/f'embeddings-{label}.json';stats=read(p)['stats'];artifacts[p.name]=sha(p)
        for key in ['apiInputs','apiRequests','apiInputTokens']:resources[key]+=stats[key]
    audit=read(directory/'drift-audit.json');assert audit['passed']
    for key in ['apiInputs','apiRequests','apiInputTokens']:resources[key]+=audit['stats'][key]
    guard_census={}
    for fold in m['protocol']['folds']:
        p=directory/f'features-{fold}.json.gz';features=zipped(p);stats=features['stats'];artifacts[p.name]=sha(p)
        resources['modelCalls']+=stats['calls'];resources['modelSeconds']+=stats['modelSeconds'];resources['featureSeconds']+=stats['seconds']
        resources['peakRss']=max(resources['peakRss'],stats['peakRss'])
        p=directory/f'inputs-{fold}.json.gz';inputs=zipped(p);artifacts[p.name]=sha(p)
        eligible=[p for p in inputs['inputs'] if not p['reason']]
        guard_census[fold]={'eligible':len(eligible),'weak':sum(p['coreTokens']<12 for p in eligible),
            'structured':sum(p['structure'] for p in eligible),'weakOrStructured':sum(p['coreTokens']<12 or p['structure'] for p in eligible)}
    seeds=m['protocol']['randomSeeds'];spread={}
    for comp in ['windows','combined']:
        for mode in ['dense','default']:
            rs=[values[f'{comp}/random-{seed}/{mode}'] for seed in seeds]
            values[f'{comp}/random-mean/{mode}']=np.mean(rs,axis=0)
            rates=np.stack([BASE['macro'](r,ids)[0] for r in rs]);spread[comp+'/'+mode]={'min':rates.min(axis=0).tolist(),'max':rates.max(axis=0).tolist()}
    rates=metrics(values,ids);comparisons={};winner=s['winner']
    for comp in ['windows','combined']:
        for mode in ['dense','default']:
            for control in dict.fromkeys(['unpruned','current',s['comparator'],'cosine-rate','random-mean']):
                comparisons[f'{comp}/{mode}/{control}']=compare(values[f'{comp}/{control}/{mode}'],values[f'{comp}/{winner}/{mode}'],ids)
    family_comparisons={n:compare(values['windows/unpruned/dense'],values['windows/'+n+'/dense'],ids) for n in s['nominees'].values()}
    mask=np.asarray(exposed,dtype=bool)
    exposed_ids=[q for q,keep in zip(ids,mask) if keep]
    exposure={'definition':'Unpruned dense top five contains at least one selector-eligible preview; fixed by the control, not treatment outcomes.',
        'questions':len(exposed_ids),'metrics':metrics({n:x[mask] for n,x in values.items()},exposed_ids)}
    vol=retention(geometries);vr=vol['arms'];fraction=vr[winner]['fraction'];randomfraction=np.mean([vr['random-'+str(seed)]['fraction'] for seed in seeds])
    volume={'winner':fraction,'cosine':vr['cosine-rate']['fraction'],'randomMean':float(randomfraction),
        'passed':bool(abs(fraction-vr['cosine-rate']['fraction'])<=.05 and abs(fraction-randomfraction)<=.05)}
    def worthwhile(c):return c['delta'][1]>=.01 and c['paired95CI'][1][0]>0 and c['delta'][0]>=-.005
    default=comparisons['windows/default/unpruned']
    passed=bool(worthwhile(comparisons['windows/dense/unpruned']) and worthwhile(comparisons['windows/dense/'+s['comparator']]) and
        comparisons['windows/dense/random-mean']['paired95CI'][1][0]>0 and default['delta'][1]>=0 and default['delta'][0]>=-.005 and volume['passed'])
    conclusion='The frozen nominee passed the practical retrieval criteria.' if passed else 'No supported improvement from the frozen nominee; retain the unpruned preview.'
    evidence=LIB['evidence_diagnostic'](directory,{'attention':winner})
    dev_rates={n:BASE['macro'](dev_values['windows/'+n+'/dense'],dev_ids)[0] for n in lock['recipes']}
    weights=sorted({tuple(r['weights']) for r in lock['recipes'].values() if r['family']=='direction'})
    direction_choices=[choose([n for n,r in lock['recipes'].items() if r['family']=='direction' and tuple(r['weights'])==w],
        dev_rates,lock['recipes'],m['protocol']['selection']['nearTie']) for w in weights]
    guards={n:sum(r.get('guarded',False) for g in geometries for r in g['retention'][n]) for n in s['recipes']}
    result={'manifest':m,'selection':s,'developmentRecipes':lock['recipes'],'developmentGrid':metrics(dev_values,dev_ids),
        'developmentDirectionChoices':direction_choices,'folds':folds,'validation':rates,'comparisons':comparisons,'eligibleExposure':exposure,'guardedPreviews':guards,'guardCensus':guard_census,
        'familyComparisons':family_comparisons,'randomSeedRange':spread,'retention':vol,'volumeCheck':volume,'evidenceDiagnostic':evidence,
        'resources':resources,'audit':audit,'passed':passed,'conclusion':conclusion,'artifactsSHA256':artifacts,
        'reportCodeSHA256':sha(Path(__file__)),'helperSHA256':sha(HERE/'preview-prune-report.py'),'graderSHA256':sha(HERE/'structural-merge-budget.py')}
    dest=HERE/'results/2026-12-02-attention-refine.json';dest.write_text(json.dumps(result,indent=2)+'\n',encoding='utf8')
    pct=lambda x:f'{100*x:.2f}'
    lines=['# Directional and value-aware preview pruning','',conclusion,'',
        f'Development evaluated {len(lock["recipes"])} configurations, then compared guards on the selected scorer. The final frozen nominee is **{winner}**; the strongest cheap comparator is **{s["comparator"]}**. Validation contains {len(ids):,} previously used questions. Failure examples also informed the design, so this is not independent confirmation.','',
        'The original core and boundaries remain intact. Every arm embeds and returns the same retained text. Decisions use a global numeric threshold; all/some/none may survive without a retention quota. Proximity corrections compete with the unchanged learned proximity signal.','',
        '## Frozen settings','', '```json',json.dumps(s['recipes'][winner],indent=2),'```','',
        '## Retrieval','', '| Arm | Dense first | Dense five | Default first | Default five |','|---|---:|---:|---:|---:|']
    names=list(dict.fromkeys(['unpruned','current',winner,s['comparator']]+list(s['nominees'].values())+['cosine-rate','random-mean']))
    for name in names:lines.append('| '+name+' | '+' | '.join(pct(rates[f'windows/{name}/{mode}']['macro'][i])+'%' for mode in ['dense','default'] for i in [0,1])+' |')
    lines+=['','## Family nominees','', '| Family | Arm | Feature / layers | Direction weights | Threshold | Guard |','|---|---|---|---|---:|---|']
    for family,name in s['nominees'].items():
        r=s['recipes'][name];lines.append(f'| {family} | {name} | {r.get("feature",r["method"])}/{r.get("pool","all")} | {r.get("weights",[.5,.5,0])} | {r["threshold"]} | {r.get("guard","none")} |')
    lines+=['','The weights are `[core→context, context→core, max(both)]`. `renorm` removes non-content attention mass from the row denominator. `vnorm` weights attention by projected-value magnitude; `vshare` also renormalizes those weighted rows. `vvector` measures the projected vector contribution after cancellation within units and across heads.','',
        '## Direction weights on development','', '| Weights | Selected threshold | Dense first | Dense five |','|---|---:|---:|---:|']
    for name in direction_choices:
        r=lock['recipes'][name];lines.append(f'| {r["weights"]} | {r["threshold"]} | {pct(dev_rates[name][0])}% | {pct(dev_rates[name][1])}% |')
    lines+=['','Each row chooses its threshold using the same development rule. Only the single family nominee proceeds as the directional comparison on validation; this table does not select a new winner.']
    lines+=['','## Frozen nominee changes','', '| Index / mode / comparator | First change [95% CI] | Five change [95% CI] |','|---|---:|---:|']
    for name,c in comparisons.items():lines.append('| '+name+' | '+' | '.join(pct(c['delta'][i])+'pp ['+pct(c['paired95CI'][i][0])+', '+pct(c['paired95CI'][i][1])+']' for i in [0,1])+' |')
    lines+=['','Intervals use 2,000 paired source-cluster bootstrap replicates within equally weighted domains. Family comparisons are secondary, unadjusted comparisons; none replaces the preselected winner.','',
        '## Retention and cost','',f'Eligible validation previews: {vr[winner]["eligible"]:,}. The nominee retained {pct(fraction)}% of removable context tokens; {vr[winner]["all"]} previews kept all, {vr[winner]["partial"]} kept some and {vr[winner]["none"]} kept none. Guarded previews count as all-kept. Native selector overflow stays unchanged in every arm.',
        f'The nominee guard preserved {guards[winner]} eligible previews. The control-defined exposure subset contains {len(exposed_ids):,} questions; descriptive metrics are included in the JSON.',
        f'Aggregate volume check: {volume["passed"]}; cosine-rate retained {pct(volume["cosine"])}%, random mean {pct(volume["randomMean"])}%. These controls match amount without per-preview quotas or query labels.','',
        f'Embedding usage: {resources["apiInputs"]:,} inputs / {resources["apiInputTokens"]:,} tokens / {resources["apiRequests"]} requests. Feature extraction: {resources["modelCalls"]:,} forwards, {resources["modelSeconds"]:.1f}s inside the model, {resources["featureSeconds"]:.1f}s total, peak observed process RSS {resources["peakRss"]/1048576:.0f} MiB.','',
        '## Verification and limits','',
        '- The instrumented ONNX graph preserves weights/operators. Original outputs and AV output-projection reconstruction were checked at 8, 128 and 512 positions.',
        '- Every eligible cached original attention score agrees within 1e-5, with identical threshold-.5 decisions. Unpruned and current ordered hits, text, citations and scores reproduce the frozen prior benchmark.',
        '- Projected value magnitudes and vector contributions measure model influence, not ground-truth semantic relevance. Residuals and subsequent nonlinear layers are not causal-attribution targets here.',
        '- Length/distance corrections are explicit experimental formulas, not learned probabilities. The uncorrected attention families retain learned positional preferences.',
        '- Preserving extra context via a guard is a separate effect from better scoring. All family settings and development scores are retained in the machine-readable report.',
        f'- Development has {guard_census["development"]["weak"]} weak-anchor previews and {guard_census["development"]["structured"]} structured previews among {guard_census["development"]["eligible"]} eligible anchors. A guard with no development coverage cannot be selected on evidence from validation.',
        '- Production defaults are unchanged. Independent validation is still needed before adoption.',
        f'- [Full results]({dest.name}) include source-domain metrics, family comparisons, all development configurations, evidence-loss diagnostics, costs and artifact hashes.','',
        '## Reproduction','', '```powershell',
        'node --test benchmarks/attention-refine-checks.mjs',
        'node benchmarks/attention-refine-run.mjs development grid',
        'benchmarks/.cache/attention-refine/python/Scripts/python.exe benchmarks/attention-refine-report.py select1 '+str(directory),
        'node benchmarks/attention-refine-run.mjs development guards',
        'benchmarks/.cache/attention-refine/python/Scripts/python.exe benchmarks/attention-refine-report.py select2 '+str(directory),
        "foreach ($fold in @('development','confirmation','fresh','holdout','replication')) {",
        '    node benchmarks/attention-refine-run.mjs $fold final',
        '    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }','}',
        'benchmarks/.cache/attention-refine/python/Scripts/python.exe benchmarks/attention-refine-report.py report '+str(directory),'```','']
    dest.with_suffix('.md').write_text('\n'.join(lines),encoding='utf8')
    print(conclusion)
    for name in names:print(name,[round(x*100,3) for x in rates['windows/'+name+'/dense']['macro'][:2]],[round(x*100,3) for x in rates['windows/'+name+'/default']['macro'][:2]])
    print('Resources',resources);print('Saved',dest)
if __name__=='__main__':
    action,path=sys.argv[1],Path(sys.argv[2]).resolve();{'select1':select1,'select2':select2,'report':report}[action](path)
