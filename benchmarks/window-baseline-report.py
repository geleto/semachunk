"""Fixed semantic-anchor versus ordinary-window comparison."""
import collections
import gzip
import hashlib
import json
import runpy
import sys
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
BASE = runpy.run_path(str(HERE/'structural-merge-budget.py'))
FIELDS = ['complete1','complete5','firstHitEvidenceF1','firstHitTokens','topFiveTokens']
ARMS = ['semantic','stride256']

def read(path):
    return json.loads(path.read_bytes())

def read_manifest(directory):
    manifest = read(directory/'manifest.json')
    assert manifest['protocol']['version'] == 2, 'Use the archived report for historical protocol versions.'
    assert manifest['protocol']['arms'] == ARMS
    return manifest

def zipped(path):
    return json.loads(gzip.decompress(path.read_bytes()))

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def grade(raw):
    docs = BASE['sources'](raw['fold'])
    values, ids = {}, None
    for run in raw['runs']:
        current = [BASE['identity'](q) for q in run['questions']]
        if ids is not None:
            assert ids == current
        ids = current
        for name, rows in BASE['grade'](run, docs).items():
            values[run['composition']+'/'+name] = rows
    return values, ids

def metrics(values, ids):
    out = {}
    for name, rows in values.items():
        mean, domains = BASE['macro'](rows, ids)
        out[name] = {'macro': mean.tolist(), 'domains': {d: v.tolist() for d,v in domains.items()}}
    return out

def compare(a, b, ids):
    delta = b-a
    mean, domains = BASE['macro'](delta, ids)
    return {'delta': mean.tolist(), 'paired95CI': BASE['interval'](delta[:,:3], ids),
            'domains': {d:v.tolist() for d,v in domains.items()},
            'gainedFirst': int(np.sum(b[:,0]>a[:,0])), 'lostFirst': int(np.sum(b[:,0]<a[:,0])),
            'gainedFive': int(np.sum(b[:,1]>a[:,1])), 'lostFive': int(np.sum(b[:,1]<a[:,1]))}

def geometry_stats(geometry, fold):
    docs, ev = BASE['sources'](fold), BASE['EV']
    out = {}
    for arm in ARMS:
        windows = [w for g in geometry for w in g['arms'][arm]]
        lengths = [w['tokens'] for w in windows]
        covered = total = repeated = 0
        overlaps = []
        for g in geometry:
            o = docs[g['source']]['o']
            ink = [(w, ev.union((o[a],o[b]) for a,b in w['ranges'])) for w in g['arms'][arm]]
            all_ink = ev.union(r for _,rs in ink for r in rs)
            covered += ev.size(all_ink)
            repeated += sum(ev.size(rs) for _,rs in ink)
            total += o[-1]
            for (a,ai),(b,bi) in zip(ink,ink[1:]):
                if a.get('region') is not None and a.get('region') == b.get('region'):
                    overlaps.append(ev.size(ev.intersect(ai,bi))/min(ev.size(ai),ev.size(bi)))
        out[arm] = {'windows':len(windows), 'uniqueEmbeddingInputs':len({w['input'] for w in windows}),
                    'embeddingTokensByOccurrence':sum(lengths), 'meanTokens':float(np.mean(lengths)),
                    'medianTokens':float(np.median(lengths)), 'p95Tokens':float(np.quantile(lengths,.95)),
                    'over512':sum(n>512 for n in lengths), 'coveredCharacters':covered,
                    'sourceCharacters':int(total), 'coverage':covered/total if total else 0,
                    'repeatedCharacters':repeated, 'coverageMultiplier':repeated/covered if covered else 0,
                    'meanAdjacentOverlap':float(np.mean(overlaps)) if overlaps else None}
    return out

def load(directory, fold, manifest):
    path = directory/('results-'+fold+'.json.gz')
    raw = zipped(path)
    assert raw['stamp'] == manifest['stamp']
    geometry_path = directory/('geometry-'+fold+'.json.gz')
    assert raw['census']['geometrySHA256'] == sha(geometry_path)
    data = read(directory/('data-'+fold+'.json'))
    docs = BASE['sources'](fold)
    for s in data['sources']:
        assert s['sourceHash'] == docs[s['source']]['hash']
    values, ids = grade(raw)
    return raw, values, ids, geometry_stats(zipped(geometry_path),fold)

def development(directory):
    manifest = read_manifest(directory)
    raw, values, ids, geometry = load(directory,'development',manifest)
    result = {'rates':metrics(values,ids),'geometry':geometry,'questions':len(ids),'sources':raw['census']['sources']}
    (directory/'development-summary.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf8')
    for n,r in result['rates'].items():
        print(n,[round(x*100,3) for x in r['macro'][:2]])
    print('Geometry',json.dumps(geometry))

def decision(comparison, protocol):
    margins = protocol['decision']
    first, five = comparison['paired95CI'][:2]
    noninferior = first[0] > -margins['noninferiorityComplete1'] and five[0] > -margins['noninferiorityComplete5']
    superior = comparison['delta'][1] >= .01 and five[0] > 0 and comparison['delta'][0] >= -.005
    worse = first[1] < -.005 or five[1] < -.01
    return {'noninferior':bool(noninferior),'superior':bool(superior),'materiallyWorse':bool(worse)}

def geometry_diagnostic(directory):
    """Post-hoc explanation only: candidate coverage and exceptional winning hits."""
    ev = BASE['EV']
    counts, oracle, ids = collections.Counter(), collections.defaultdict(list), []
    examples = {}
    for fold in ['confirmation','fresh','holdout','replication']:
        raw = zipped(directory/('results-'+fold+'.json.gz'))
        geometry = zipped(directory/('geometry-'+fold+'.json.gz'))
        docs, run = BASE['sources'](fold), raw['runs'][0]
        rows, views = BASE['grade'](run,docs), run['views']
        geo = {g['source']:g for g in geometry}
        exceptions = {(g['source'],tuple(map(tuple,w['raw']))):w['exception']
                      for g in geometry for w in g['arms']['semantic'] if w.get('exception')}
        def exception(i):
            v = views[i]
            return exceptions.get((v['source'],tuple(map(tuple,v['raw']))))
        def complete(hits, references):
            return any(ev.size(ev.intersect(ev.union(r for i in hits if views[i]['source']==s
                         for r in views[i]['ink']),ref))==ev.size(ref) for s,ref in references)
        for i,q in enumerate(run['questions']):
            source_refs = [(q['source'],r) for r in q.get('references',[q.get('ranges')])]
            source_refs += [(x['source'],x['ranges']) for x in q.get('alternativeSources',[])]
            refs = [(s,ev.union((docs[s]['o'][a],docs[s]['o'][b]) for a,b in rs)) for s,rs in source_refs]
            ids.append(BASE['identity'](q))
            for arm in ARMS:
                covered = False
                for s,ref in refs:
                    o = docs[s]['o']
                    for w in geo[s]['arms'][arm]:
                        ink = ev.union((o[a],o[b]) for a,b in w['ranges'])
                        covered |= ev.size(ev.intersect(ink,ref))==ev.size(ref)
                oracle[arm].append([int(covered)])
            for mode in ['dense','default']:
                semantic_hits = q['hits']['semantic/'+mode]
                for arm in ARMS[1:]:
                    a,z = rows['semantic/'+mode][i],rows[arm+'/'+mode][i]
                    key = arm+'/'+mode
                    if a[0]>z[0]:
                        counts[key+'/firstLost'] += 1
                        if exception(semantic_hits[0])=='oversized-core':
                            counts[key+'/firstLostOversized'] += 1
                    if a[1]>z[1]:
                        counts[key+'/fiveLost'] += 1
                        if not complete([v for v in semantic_hits if exception(v)!='oversized-core'],refs):
                            counts[key+'/fiveLostNeedsOversized'] += 1
                    if a[1]!=z[1]:
                        direction = 'win' if z[1]>a[1] else 'loss'
                        # First changed question per domain/direction, in frozen corpus order.
                        sample_key = key+'/'+direction+'/'+q['domain']
                        if sample_key not in examples:
                            examples[sample_key] = {'fold':fold,'source':q['source'],'id':q['id'],
                                'question':q['text'],'references':source_refs,
                                'semantic':[{'source':views[v]['source'],'raw':views[v]['raw'],
                                    'ranges':views[v]['ranges'],'tokens':views[v]['tokens']} for v in semantic_hits],
                                'ordinary':[{'source':views[v]['source'],'raw':views[v]['raw'],
                                    'ranges':views[v]['ranges'],'tokens':views[v]['tokens']}
                                    for v in q['hits'][arm+'/'+mode]]}
    return {'counts':dict(counts),'oracleComplete1':{a:float(BASE['macro'](np.asarray(r),ids)[0][0])
             for a,r in oracle.items()},'examples':examples,
             'interpretation':'Descriptive post-hoc diagnostics, not a causal attribution or a selection criterion.'}

def report(directory):
    manifest = read_manifest(directory)
    lock = read(directory/'development-lock.json')
    assert lock['stamp'] == manifest['stamp']
    assert lock['resultSHA256'] == sha(directory/'results-development.json.gz')
    all_values, all_ids, folds, artifacts = {}, [], {}, {}
    resource = {'newTokens':0,'newInputs':0,'apiRequests':0,'seconds':0,'peakRss':0}
    audit = read(directory/'drift-audit.json')
    assert audit['passed']
    for target, key in [('newTokens','apiInputTokens'),('newInputs','apiInputs'),('apiRequests','apiRequests')]:
        resource[target] += audit['stats'][key]
    for fold in manifest['protocol']['folds']:
        raw, values, ids, geo = load(directory,fold,manifest)
        folds[fold] = {'rates':metrics(values,ids),'geometry':geo,'census':raw['census'],'questions':len(ids)}
        for suffix in ['results-'+fold+'.json.gz','geometry-'+fold+'.json.gz','budget-'+fold+'.json','embeddings-'+fold+'.json']:
            artifacts[suffix] = sha(directory/suffix)
        resource['seconds'] += raw['seconds']
        resource['peakRss'] = max(resource['peakRss'],raw['peakRss'])
        for target, key in [('newTokens','apiInputTokens'),('newInputs','apiInputs'),('apiRequests','apiRequests')]:
            resource[target] += raw['embeddings']['stats'][key]
        if fold == 'development':
            continue
        all_ids.extend(ids)
        for n,v in values.items():
            all_values.setdefault(n,[]).append(v)
    values = {n:np.concatenate(v) for n,v in all_values.items()}
    rates = metrics(values,all_ids)
    comparisons = {}
    for composition in ['windows','combined']:
        for mode in ['dense','default']:
            base = values[composition+'/semantic/'+mode]
            for arm in ARMS[1:]:
                key = composition+'/'+arm+'/'+mode
                comparisons[key] = compare(base,values[key],all_ids)
    verdict = {n:decision(c,manifest['protocol']) for n,c in comparisons.items()}
    primary = verdict['windows/stride256/dense']
    default = verdict['windows/stride256/default']
    if primary['noninferior'] and default['noninferior']:
        conclusion = 'Fixed-stride windows meet the predefined non-inferiority margins in dense and default window retrieval.'
    elif primary['materiallyWorse']:
        conclusion = 'Fixed-stride windows are materially worse than semantic-anchored windows in the primary comparison.'
    else:
        conclusion = 'The comparison does not establish equivalence or a reliable practical winner between fixed-stride and semantic-anchored windows.'
    diagnostic = geometry_diagnostic(directory)
    result = {'manifest':manifest,'metricOrder':FIELDS,'developmentLock':lock,'folds':folds,'validation':rates,
              'comparisonsToSemantic':comparisons,'verdict':verdict,'conclusion':conclusion,
              'geometryDiagnostic':diagnostic,
              'resources':resource,'audit':audit,'artifactsSHA256':artifacts,'reportCodeSHA256':sha(Path(__file__)),
              'graderSHA256':sha(HERE/'structural-merge-budget.py')}
    protocol = manifest['protocol']
    dest = HERE/'results'/f'{protocol["date"]}-window-baseline-v{protocol["version"]}.json'
    dest.write_text(json.dumps(result,indent=2)+'\n',encoding='utf8')
    pct = lambda x:f'{100*x:.2f}'
    lines = [
        '# Ordinary sliding windows versus semantic-anchored passages','',
        'Date: '+protocol['date']+'. '+conclusion,'',
        'The primary comparison embeds and returns each candidate as exactly the same text. It tests window construction with pure window cosine, plus the unchanged lexical reranker as a second mode. These scores are not directly comparable with the earlier combined production scorer, which also blended core-derived paragraph/section scores and structural candidates.','',
        '## Fixed design','',
        '- Semantic: existing reader passages, with duplicate cited spans removed in source order.',
        '- Stride256: ordinary 512-token windows every 256 tokens, with an end-aligned final window. It uses no semantic counts or exception windows. Its index size and handling of oversized cores differ from the semantic arm.',
        '- All ordinary windows respect the same authored section/article/record scope boundaries. They can cut sentences, but preserve Unicode characters and exact source citations.',
        '- Window-only search isolates the window representation. The combined diagnostic adds the same unchanged structural companion to every arm.',
        '- Both arms were fixed before retrieval outcomes. There was no development selection or validation retuning.',
        f'- Validation uses {len(all_ids):,} questions on four previously used folds; it is not a new untouched confirmation set.',
        '- Paired intervals use 2,000 source-cluster bootstrap replicates within equally weighted domains. Non-inferiority requires lower 95% bounds above −1pp complete@5 and −0.5pp complete@1; an insignificant difference alone is insufficient.','',
        '## Validation results','',
        '| Index | Window rule | Dense complete@1 | Dense complete@5 | Default complete@1 | Default complete@5 |',
        '|---|---|---:|---:|---:|---:|'
    ]
    for composition in ['windows','combined']:
        for arm in ARMS:
            cells=[pct(rates[composition+'/'+arm+'/'+mode]['macro'][i])+'%' for mode in ['dense','default'] for i in [0,1]]
            lines.append('| '+composition+' | '+arm+' | '+' | '.join(cells)+' |')
    lines += ['', 'The arms differ in candidate count, sentence preservation and oversized-passage handling. Score differences cannot be attributed solely to semantic placement.']
    lines += ['', '## Paired changes from semantic windows','',
              '| Index / arm / mode | Complete@1 change [95% CI] | Complete@5 change [95% CI] | Non-inferior |',
              '|---|---:|---:|---|']
    for name,c in comparisons.items():
        cells=[]
        for i in [0,1]:
            lo,hi=c['paired95CI'][i]
            cells.append(pct(c['delta'][i])+'pp ['+pct(lo)+', '+pct(hi)+']')
        lines.append('| '+name+' | '+' | '.join(cells)+' | '+str(verdict[name]['noninferior'])+' |')
    lines += ['', '## Candidate geometry','',
              'Counts are unique cited occurrences, not raw chunk counts. Semantic token means include oversized passages. Coverage counts non-whitespace canonical source characters; the multiplier measures repeated coverage across overlapping candidates.','',
              '| Fold | Arm | Windows | Mean tokens | p95 tokens | Source coverage | Coverage multiplier |',
              '|---|---|---:|---:|---:|---:|---:|']
    for fold,f in folds.items():
        for arm,g in f['geometry'].items():
            lines.append(f'| {fold} | {arm} | {g["windows"]} | {g["meanTokens"]:.1f} | {g["p95Tokens"]:.1f} | {pct(g["coverage"])}% | {g["coverageMultiplier"]:.2f} |')
    lines += ['', '| Fold | Semantic oversized cores | Semantic cross-scope cores |',
              '|---|---:|---:|']
    for fold,f in folds.items():
        c=f['census']
        lines.append(f'| {fold} | {c["oversized"]} | {c["crossScope"]} |')
    lines += ['', '## Domain effects','',
              'Complete@5 changes in the primary window-only dense comparison, in percentage points.','',
              '| Domain | Stride256 |','|---|---:|']
    for d in comparisons['windows/stride256/dense']['domains']:
        lines.append('| '+d+' | '+' | '.join(pct(comparisons['windows/'+a+'/dense']['domains'][d][1]) for a in ARMS[1:])+' |')
    lines += ['', '## Passage focus and returned tokens','',
              '| Index / rule | Default first-hit evidence F1 | Mean first-hit tokens | Mean top-five tokens |',
              '|---|---:|---:|---:|']
    for composition in ['windows','combined']:
        for arm in ARMS:
            r=rates[composition+'/'+arm+'/default']['macro']
            lines.append(f'| {composition}/{arm} | {pct(r[2])}% | {r[3]:.1f} | {r[4]:.1f} |')
    lines += ['', '## Why the standalone comparison needs care','',
              'These diagnostics were added after the fixed retrieval results; they explain the result and do not select a replacement configuration.','',
              '| Rule | Questions with all cited evidence in some single candidate (equal-domain macro) |',
              '|---|---:|']
    for arm,value in diagnostic['oracleComplete1'].items():
        lines.append('| '+arm+' | '+pct(value)+'% |')
    lines += ['', 'This is an oracle ceiling for first-hit coverage, regardless of ranking. Ordinary windows can divide evidence that one semantic window contains. The JSON report records the first top-five win and loss per domain in frozen source order.',
              '', '| Standalone stride losses | Total questions | Semantic success used an oversized passage |',
              '|---|---:|---:|']
    dc = diagnostic['counts']
    for mode in ['dense','default']:
        for label,key,exception_key in [('First hit','firstLost','firstLostOversized'),
                                        ('Top five','fiveLost','fiveLostNeedsOversized')]:
            lines.append(f'| {mode}: {label} | {dc.get("stride256/"+mode+"/"+key,0)} | {dc.get("stride256/"+mode+"/"+exception_key,0)} |')
    lines += ['', 'These are raw loss counts before subtracting gains, not domain-weighted rates. For top-five losses, the last column means removing the oversized hits from the semantic result destroys its full evidence coverage. This association is not proof that a different fixed-window ranking could not retrieve that evidence.']
    lines += ['', '## Cost and checks','',
              f'- {resource["newInputs"]:,} new embedding inputs; {resource["newTokens"]:,} provider-reported tokens in {resource["apiRequests"]} requests, including the fresh drift audit.',
              f'- Fresh/frozen embedding audit minimum cosine: {min(r["cosine"] for r in audit["results"]):.10f}; fixed acceptance threshold 0.9999.',
              f'- Sum of preparation/embedding/evaluation process times: {resource["seconds"]:.1f}s; largest process RSS {resource["peakRss"]/1048576:.0f} MiB.',
              '- Existing core/query vectors, corpus identities and semantic geometry were checked against the previous experiment. New provider inputs were allowlisted and assigned numeric token allowances before requests.',
              '- All three benchmark checks pass. Every experimental window hit was checked against its exact embedding input and source citations. Tests cover Unicode-safe cuts, token ceilings, structural boundaries, duplicate occurrences, identical-arm ranking parity, and pure full-window cosine.',
              '- The semantic geometry was replayed to build the experimental control and structural companion. These preparation timings are not a production indexing-cost comparison. The standalone stride rule itself requires no semantic embeddings to place its windows.',
              f'- Run directory: §benchmarks/.cache/window-baseline/{directory.name}§.',
              f'- [Machine-readable results]({dest.name}) contain all folds, modes, geometry, confidence intervals and artifact checksums.','',
              '## Reproduction','', '§§§sh',
              'node --test benchmarks/window-baseline-checks.mjs',
              'node benchmarks/window-baseline-run.mjs development census',
              'node benchmarks/window-baseline-run.mjs development',
              'node benchmarks/window-baseline-run.mjs confirmation',
              'node benchmarks/window-baseline-run.mjs fresh',
              'node benchmarks/window-baseline-run.mjs holdout',
              'node benchmarks/window-baseline-run.mjs replication',
              'python benchmarks/window-baseline-report.py report benchmarks/.cache/window-baseline/'+directory.name,
              '§§§','']
    dest.with_suffix('.md').write_text('\n'.join(lines).replace('§',chr(96)),encoding='utf8')
    print(conclusion)
    for name,r in rates.items():
        print(name,[round(x*100,3) for x in r['macro'][:2]])
    print('Resources',resource)
    print('Saved',dest)

if __name__ == '__main__':
    action,directory=sys.argv[1],Path(sys.argv[2]).resolve()
    {'development':development,'report':report}[action](directory)
