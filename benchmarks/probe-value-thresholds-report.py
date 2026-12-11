"""Report the separate development-only screen of larger V-vector thresholds."""
import json,runpy,sys
from pathlib import Path
HERE=Path(__file__).resolve().parent
LIB=runpy.run_path(str(HERE/'preview-prune-report.py'))
read,load,sha,pick=[LIB[k] for k in ['read','load','sha','pick']]

directory=Path(sys.argv[1]).resolve();m=read(directory/'manifest.json')
raw,values,ids,geometry=load(directory,'development','candidates',m)
recipes=raw['recipes'];rates={n:LIB['BASE']['macro'](values['windows/'+n+'/dense'],ids)[0] for n in recipes}
names=[n for n in recipes if n.startswith('vector-')]
winner=pick(names,rates,.0015,lambda n:(recipes[n]['threshold'],recipes[n]['weights'][2],n))
light=pick([n for n in names if recipes[n]['threshold']==1.5],rates,.0015,lambda n:(recipes[n]['weights'][2],n))
advance=bool(recipes[winner]['threshold']>1.5 and rates[winner][1]>max(rates['unpruned'][1],rates[light][1])+.0015 and rates[winner][0]>=rates['unpruned'][0]-.005)
selection={'stamp':m['stamp'],'developmentSHA256':sha(directory/'results-development-candidates.json.gz'),
    'winner':winner,'advance':advance,'recipes':{n:recipes[n] for n in ['unpruned','current','drop','cosine',winner]},
    'selectionCodeSHA256':sha(Path(__file__))}
target=directory/'selection.json'
if target.exists():assert read(target)==selection
else:target.write_text(json.dumps(selection,indent=2)+'\n',encoding='utf8')
retention=LIB['retention'](geometry)
result={'manifest':m,'selection':selection,'development':LIB['metrics'](values,ids),'recipes':recipes,'retention':retention,
        'embeddingStages':raw['embeddingStages'],'newModelCalls':0,'note':'A separate development screen, frozen before reused-validation retrieval. Not a replacement selected using validation.'}
destination=HERE/'results/2026-12-02-value-threshold-probe.json';destination.write_text(json.dumps(result,indent=2)+'\n',encoding='utf8')
pct=lambda x:f'{100*x:.2f}'
lines=['# Larger value-contribution thresholds','',m['protocol']['extension']['reason'],'',
    'This separate screen extends the initial threshold range on development only. It reuses the exact cached features and keeps a global threshold. No per-preview quota is imposed.','',
    '| Weights / cutoff | Dense first | Dense five | Context tokens retained |','|---|---:|---:|---:|']
for n in ['unpruned','current']+names:
    label=n if not n.startswith('vector-') else str(recipes[n]['weights'])+' / '+str(recipes[n]['threshold'])
    lines.append(f'| {label} | {pct(rates[n][0])}% | {pct(rates[n][1])}% | {pct(retention["arms"][n]["fraction"])}% |')
lines+=['',f'Selected development candidate: `{winner}`. Advance to reused validation: **{advance}**.',
    m['protocol']['extension']['selection'],'',
    'The screen adds eight vector settings (including two 1.5-cutoff controls); six are higher-cutoff additions to the main grid. All settings were declared before their retrieval outcomes were inspected.',
    '','[Machine-readable results](2026-12-02-value-threshold-probe.json) contain provenance, all development scores, retained volume and embedding costs.','']
destination.with_suffix('.md').write_text('\n'.join(lines),encoding='utf8')
print('Selected',winner,'advance',advance)
for n in ['unpruned','current']+names:print(n,[round(x*100,3) for x in rates[n][:2]],'retained',round(retention['arms'][n]['fraction']*100,2))
print('Saved',destination)
