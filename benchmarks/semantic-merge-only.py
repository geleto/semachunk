"""Select merge-only settings on development, then grade frozen validation runs."""
import collections
import hashlib
import json
import runpy
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE / '.cache/semantic-merge-only'
PROTOCOL = json.loads((HERE / 'semantic-merge-only-protocol.json').read_bytes())
BASE = runpy.run_path(str(HERE / 'structural-merge-budget.py'))
SIZES = runpy.run_path(str(HERE / 'headed-chunk-sizes.py'))
CONFIGS = {c['name']: c for c in PROTOCOL['configurations']}
REFS = {c['name']: c for c in PROTOCOL['references']}
MODES = ('dense', 'default')
BASELINE = 'capped512-t015'


def digest(value):
    return hashlib.sha256(json.dumps(value, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()


def load(fold, names, extras=()):
    configs = {**CONFIGS, **{c['name']: c for c in extras}}
    docs = BASE['sources'](fold)
    questions, values, geometry, raw, files, labels, vectors = {}, {}, {}, {}, {}, {}, {}
    checks = 0
    expected_sources = None
    for name in [*REFS, *names]:
        reference = REFS.get(name)
        if reference:
            study = reference['study']
            path = HERE / '.cache' / study / fold / (reference['configuration']+'.json.gz')
            protocol = json.loads((HERE / (study+'-protocol.json')).read_bytes())
            runtime = 'a81f43fd4fb0fe1aa820678e55037d5b3889284219539676163837dd85f4a761'
        else:
            path = ROOT / fold / (name+'.json.gz')
            protocol, runtime = PROTOCOL, PROTOCOL['implementationHash']
        data = BASE['zipped'](path)
        assert data['stamp']['implementationHash'] == runtime
        assert data['stamp']['protocolHash'] == digest(protocol)
        assert not data['stamp']['smoke']
        if not reference:
            assert data['config'] == configs[name]
        geom = data['geometry']
        assert len(geom) == len(docs)
        for g in geom:
            assert g['sourceHash'] == docs[g['source']]['hash']
            for h, v in g.get('vectorDigests', []):
                key = g['source'], h
                if key in vectors:
                    assert vectors[key] == v, (fold, name, 'Shared embedding changed', key)
                    checks += 1
                vectors[key] = v
        identities = [(g['source'], g['domain'], g['format'], g['rawHash'], g['sourceHash']) for g in geom]
        expected_sources = expected_sources or identities
        assert identities == expected_sources
        geometry[name], raw[name] = geom, data['runs']
        files[name] = dict(path=str(path.relative_to(HERE)), sha256=hashlib.sha256(path.read_bytes()).hexdigest())
        for run in data['runs']:
            scope = run['scope']
            ids = [BASE['identity'](q) for q in run['questions']]
            assert len(ids) == len(set(ids))
            questions.setdefault(scope, ids)
            assert questions[scope] == ids
            current = [{k: v for k, v in q.items() if k != 'hits'} for q in run['questions']]
            labels.setdefault(scope, current)
            assert labels[scope] == current
            values.setdefault(scope, {})[name] = BASE['grade'](run, docs)
    companion = lambda name: [[c for c in g['cores'] if c['layout'] == 'blocks'] for g in geometry[name]]
    for name in geometry:
        assert companion(name) == companion(BASELINE), (fold, name, 'Structural companion changed')
        if name.endswith('-read512') and name.removesuffix('-read512') in geometry:
            original = name.removesuffix('-read512')
            assert [g['cores'] for g in geometry[name]] == [g['cores'] for g in geometry[original]], (fold, name, 'Passage target changed cores')
    return questions, values, geometry, raw, files, checks


def choose(names, rates, fields):
    near = list(names)
    for field in fields:
        best = max(rates[n][field] for n in near)
        near = [n for n in near if rates[n][field] >= best-PROTOCOL['selection']['tolerance']]
    return min(near, key=lambda n: (rates[n][3], abs(CONFIGS[n]['maxChunkSize']-512),
        abs(CONFIGS[n]['similarityThreshold']-.15), CONFIGS[n]['maxChunkSize'], CONFIGS[n]['similarityThreshold']))


def select():
    qs, values, geom, _, files, checks = load('development', list(CONFIGS))
    rows, ids = values['development'], qs['development']
    rates = {n: BASE['macro'](m['dense'], ids)[0] for n, m in rows.items()}
    p95 = {n: float(np.quantile(m['dense'][:, 3], .95)) for n, m in rows.items()}
    eligible = [n for n in CONFIGS if rates[n][3] <= rates[BASELINE][3]*1.1 and p95[n] <= p95[BASELINE]*1.1]
    fallback = not eligible
    if fallback:
        shortest = min(rates[n][3] for n in CONFIGS)
        eligible = [n for n in CONFIGS if rates[n][3] == shortest]
    selected = dict(practical=choose(eligible, rates, [1, 0, 2]),
        coverage=choose(CONFIGS, rates, [1, 0, 2]), first=choose(CONFIGS, rates, [0, 1, 2]))
    finalists = set(selected.values()) | {'semantic512-t015', 'semantic1024-t005'}
    extras = [{**CONFIGS[n], 'name':n+'-read512', 'maxPassageSize':512}
              for n in dict.fromkeys([selected['practical'], 'semantic512-t015'])]
    result = dict(protocolHash=digest(PROTOCOL), implementationHash=PROTOCOL['implementationHash'],
        questions=len(ids), selected=selected, practicalEligible=eligible, practicalFallback=fallback,
        validationConfigurations=[n for n in CONFIGS if n in finalists]+[c['name'] for c in extras],
        extraConfigurations=extras, rates=BASE['summarize'](rows, ids), firstTokensP95=p95,
        files=files, sharedVectorChecks=checks, geometry=SIZES['geometry']([geom], geom))
    path = ROOT / 'selection.json'
    if path.exists():
        assert json.loads(path.read_bytes()) == result, 'Frozen selection changed'
    else:
        path.write_text(json.dumps(result, indent=2)+'\n', encoding='utf8')
    print('Frozen development selection:', json.dumps(selected), flush=True)
    for n, row in rates.items():
        print(n, np.round(row*[100,100,100,1,1], 2).tolist(), 'p95', p95[n])


def summary(values, questions, selection):
    comparisons = []
    for after in selection['validationConfigurations']:
        if after not in values:
            continue
        references = ['capped512-t015-read512'] if after.endswith('-read512') else [BASELINE, 'capped1024-t005', 'semantic512-t015']
        for before in references:
            if before == after:
                continue
            modes = {}
            for mode in MODES:
                a, b = values[before][mode], values[after][mode]
                modes[mode] = dict(delta=BASE['macro'](b-a, questions)[0].tolist(), ci95=BASE['interval'](b-a, questions),
                    gainedFirst=int(((a[:,0] == 0) & (b[:,0] == 1)).sum()), lostFirst=int(((a[:,0] == 1) & (b[:,0] == 0)).sum()),
                    gainedFive=int(((a[:,1] == 0) & (b[:,1] == 1)).sum()), lostFive=int(((a[:,1] == 1) & (b[:,1] == 0)).sum()))
            comparisons.append(dict(before=before, after=after, modes=modes))
    lengths = {n: {m: dict(firstP95=float(np.quantile(rows[:,3],.95)), firstMax=float(rows[:,3].max()),
        fiveP95=float(np.quantile(rows[:,4],.95))) for m, rows in modes.items()} for n, modes in values.items()}
    return dict(questions=len(questions), questionSources=len({q[1] for q in questions}),
        rates=BASE['summarize'](values, questions), lengths=lengths, comparisons=comparisons)


def examples_for(fold, values, raw, selection):
    out = []
    for name in dict.fromkeys([*selection['selected'].values(),'semantic512-t015']):
        a_run = next(r for r in raw[BASELINE] if r['scope'] == fold)
        b_run = next(r for r in raw[name] if r['scope'] == fold)
        for mode in MODES:
            a, b = values[BASELINE][mode], values[name][mode]
            for label, col, positive in [('gainedFirst',0,True),('lostFirst',0,False),('gainedFive',1,True),('lostFive',1,False)]:
                changes = (b[:,col]-a[:,col])*(1 if positive else -1)
                for i in np.flatnonzero(changes > 0)[:2]:
                    q = a_run['questions'][i]
                    def hits(run):
                        return [dict(source=v['source'], raw=v['raw'], ranges=v['ranges'], tokens=v['tokens'], excerpt=v['text'][:1200])
                                for j in run['questions'][i]['hits'][mode] for v in [run['views'][j]]]
                    out.append(dict(fold=fold, after=name, mode=mode, change=label, question=q['text'],
                        source=q['source'], id=q['id'], references=q['references'],
                        beforeMetrics=a[i].tolist(), afterMetrics=b[i].tolist(), before=hits(a_run), afterHits=hits(b_run)))
    return out


def report():
    selection = json.loads((ROOT / 'selection.json').read_bytes())
    assert selection['protocolHash'] == digest(PROTOCOL)
    names = selection['validationConfigurations']
    result = dict(protocol=PROTOCOL, selection=selection, fields=PROTOCOL['metrics'], scopes={}, files={})
    questions, groups, examples, checks = [], [], [], 0
    combined = collections.defaultdict(lambda: collections.defaultdict(list))
    for fold in PROTOCOL['folds']:
        qs, values, geom, raw, files, count = load(fold, names, selection['extraConfigurations'])
        if fold == 'development':
            assert all(files[n] == selection['files'][n] for n in names if n in selection['files'])
        result['files'][fold] = files
        groups.append(geom)
        checks += count
        for scope, ids in qs.items():
            result['scopes'][scope] = summary(values[scope], ids, selection)
            result['scopes'][scope]['sources'] = len(next(iter(geom.values())))
            if scope == fold and fold != 'development':
                questions.extend(ids)
                for name, modes in values[scope].items():
                    for mode, rows in modes.items():
                        combined[name][mode].append(rows)
        if fold != 'development':
            examples.extend(examples_for(fold, values[fold], raw, selection))
        print('Graded', fold, len(qs[fold]), 'questions', flush=True)
    assert len(questions) == len(set(questions))
    values = {n: {m: np.vstack(rows) for m, rows in modes.items()} for n, modes in combined.items()}
    result['validation'] = summary(values, questions, selection)
    result['validation']['sources'] = sum(len(next(iter(g.values()))) for g in groups[1:])
    by_source = {g['source']: g for group in groups[1:] for g in group[BASELINE]}
    result['validationSubsets'] = {}
    for label, present in [('nativeHeadings',True),('noNativeHeadings',False)]:
        ix = [i for i, q in enumerate(questions) if bool(by_source[q[1]]['nativeHeadings']) == present]
        subset = {n: {m: rows[ix] for m, rows in modes.items()} for n, modes in values.items()}
        result['validationSubsets'][label] = summary(subset, [questions[i] for i in ix], selection)
    result['geometry'] = SIZES['geometry'](groups, [*REFS,*names])
    configs = {**CONFIGS, **{c['name']: c for c in selection['extraConfigurations']}}
    for name in names:
        sizes = np.asarray([c['tokens'] for group in groups for g in group[name] for c in g['cores'] if c['layout']=='semantic'])
        result['geometry'][name]['layouts']['semantic'].update(
            aboveMergeTarget=int((sizes > configs[name]['maxChunkSize']).sum()),
            abovePassageTarget=int((sizes > configs[name]['maxPassageSize']).sum()))
    usage = [json.loads(f.read_bytes()) for f in sorted((ROOT / 'executions').glob('*.json'))]
    assert all(u['stamp']['protocolHash'] == digest(PROTOCOL) for u in usage)
    result['usage'] = [dict(started=u['started'], completed=u['completed'], args=u['args'],
        apiRequests=sum(s['apiRequests'] for s in u['replayStats']), apiInputTokens=sum(s['apiInputTokens'] for s in u['replayStats'])) for u in usage]
    validation_searches = sum(v['questions'] for k,v in result['scopes'].items() if k != 'development')*len(MODES)
    result['integrity'] = dict(semanticCompanionIdentical=True, passageTargetLeavesCoresIdentical=True, sharedVectorChecks=checks,
        developmentSharedVectorChecks=selection['sharedVectorChecks'], comparedQuestions=sum(result['scopes'][f]['questions'] for f in PROTOCOL['folds']),
        newPublicSearches=selection['questions']*len(MODES)*(len(CONFIGS)+len(selection['extraConfigurations']))+validation_searches*len(names),
        apiRequests=sum(u['apiRequests'] for u in result['usage']), apiInputTokens=sum(u['apiInputTokens'] for u in result['usage']))
    result['decision'] = dict(removeSizeForcedSemanticSplitting=True, maxChunkSizeTokens=512,
        maxChunkSizeCharacters=2048, similarityThreshold=.15, maxPassageSizeTokens=512,
        reason='Retain incumbent settings: the development-selected 256/0.20 nominee did not establish an improvement on validation and had lower first-result scores. No replacement setting was selected from validation.')
    output = HERE / 'results/2026-11-30-semantic-merge-only.json'
    output.write_text(json.dumps(result, indent=2)+'\n', encoding='utf8')
    (HERE / 'results/2026-11-30-semantic-merge-only-examples.json').write_text(json.dumps(examples,indent=2)+'\n',encoding='utf8')
    for name, modes in result['validation']['rates'].items():
        print(name, {m: np.round(np.asarray(v['macro'])*[100,100,100,1,1],2).tolist() for m,v in modes.items()})
    print('Wrote', output)


if __name__ == '__main__':
    assert len(sys.argv) == 2 and sys.argv[1] in ('select','report')
    {'select':select, 'report':report}[sys.argv[1]]()
