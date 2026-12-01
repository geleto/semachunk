"""Choose semantic threshold finalists on development, then grade frozen validation runs."""
import collections
import hashlib
import json
import runpy
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE / '.cache/headed-thresholds'
PARENT = HERE / '.cache/headed-chunk-sizes'
SCOPES = HERE / '.cache/headed-scopes'
PROTOCOL = json.loads((HERE / 'headed-thresholds-protocol.json').read_bytes())
PARENT_PROTOCOL = json.loads((HERE / 'headed-chunk-sizes-protocol.json').read_bytes())
SCOPE_PROTOCOL = json.loads((HERE / 'headed-scopes-protocol.json').read_bytes())
RUNTIMES = json.loads((HERE / 'headed-scopes-runtimes.json').read_bytes())
SIZES = runpy.run_path(str(HERE / 'headed-chunk-sizes.py'))
BASE = SIZES['BASE']
CONFIGS = {c['name']: c for c in PROTOCOL['configurations']}
MODES = ['dense', 'default']
digest = SIZES['digest']
FIELDS = PROTOCOL['metrics']


def incumbent(size):
    return next(n for n, c in CONFIGS.items() if c['maxChunkSize'] == size and c['similarityThreshold'] == .15)


def load(fold, names):
    docs = BASE['sources'](fold)
    questions, labels, values, geometry, raw, files = {}, {}, {}, {}, {}, {}
    expected_sources = None
    vectors, repeated_vectors = {}, 0
    for name in names:
        config = CONFIGS[name]
        reused = 'reuse' in config
        path = (PARENT if reused else ROOT) / fold / (config.get('reuse', name)+'.json.gz')
        data = BASE['zipped'](path)
        expected = next(c for c in PARENT_PROTOCOL['configurations'] if c['name'] == config['reuse']) if reused else config
        assert data['config'] == expected
        if reused:
            assert expected['maxChunkSize'] == config['maxChunkSize'] and expected['maxPassageSize'] == config['maxPassageSize']
            assert expected['strategy'] == 'semantic' and config['similarityThreshold'] == PARENT_PROTOCOL['fixed']['similarityThreshold']
        stamp = data['stamp']
        assert stamp['implementationHash'] == PROTOCOL['implementationHash'] == RUNTIMES['scoped']['implementationHash']
        assert stamp['protocolHash'] == digest(PARENT_PROTOCOL if reused else PROTOCOL)
        assert stamp['model'] == PROTOCOL['model'] and stamp['dimension'] == PROTOCOL['dimensions'] and not stamp['smoke']
        geom = data['geometry']
        if reused:
            # Replayed references participate in the exact-vector audit too. Require
            # every returned passage and ranking to match the preceding size study.
            replay_path = ROOT / fold / (name+'.json.gz')
            replay = BASE['zipped'](replay_path)
            assert replay['config'] == config
            assert replay['stamp'] == dict(stamp, protocolHash=digest(PROTOCOL))
            assert replay['runs'] == data['runs'], (fold, name, 'Reference retrieval changed')
            assert [[g['source'], g['cores']] for g in replay['geometry']] == [[g['source'], g['cores']] for g in geom]
            geom = replay['geometry']
        assert len(geom) == len(docs) == len({g['source'] for g in geom})
        for g in geom:
            assert g['sourceHash'] == docs[g['source']]['hash']
            assert len(g['vectorDigests']) == g['embeddingInputs'] == len({h for h, _ in g['vectorDigests']})
            for h, v in g['vectorDigests']:
                assert isinstance(v, str) and len(v) == 64
                key = g['source'], h
                if key in vectors:
                    assert vectors[key] == v, (fold, name, 'Shared embedding changed', key)
                    repeated_vectors += 1
                vectors[key] = v
        identities = [(g['source'], g['domain'], g['format'], g['rawHash'], g['sourceHash']) for g in geom]
        expected_sources = expected_sources or identities
        assert identities == expected_sources
        geometry[name], raw[name] = geom, data['runs']
        files[name] = dict(path=str(path.relative_to(HERE)), sha256=hashlib.sha256(path.read_bytes()).hexdigest(), reused=reused)
        if reused:
            files[name]['referenceReplay'] = dict(path=str(replay_path.relative_to(HERE)), sha256=hashlib.sha256(replay_path.read_bytes()).hexdigest())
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
    reference = companion(incumbent(512))
    for name in names:
        assert companion(name) == reference, (fold, name, 'Structural companion changed')
    # Keep the old scope-regression questions fixed, rather than redefining losses for each threshold.
    historical = {}
    for arm in ('before', 'scoped'):
        data = BASE['zipped'](SCOPES / fold / ('semantic512-'+arm+'.json.gz'))
        assert data['stamp']['implementationHash'] == RUNTIMES[arm]['implementationHash']
        assert data['stamp']['protocolHash'] == digest(SCOPE_PROTOCOL)
        for run in data['runs']:
            scope = run['scope']
            assert labels[scope] == [{k: v for k, v in q.items() if k != 'hits'} for q in run['questions']]
            historical.setdefault(scope, {})[arm] = BASE['grade'](run, docs)
    return questions, values, geometry, raw, historical, files, repeated_vectors


def choose(names, rates, fields):
    near = list(names)
    for field in fields:
        best = max(rates[n][field] for n in near)
        near = [n for n in near if rates[n][field] >= best-PROTOCOL['selection']['tolerance']]
    return min(near, key=lambda n: (rates[n][3], abs(CONFIGS[n]['similarityThreshold']-.15), CONFIGS[n]['similarityThreshold']))


def select():
    qs, values, geom, _, _, files, checks = load('development', list(CONFIGS))
    rates = {n: BASE['macro'](m['dense'], qs['development'])[0] for n, m in values['development'].items()}
    selected, finalists = {}, set()
    for size in PROTOCOL['chunkTargets']:
        candidates = [n for n, c in CONFIGS.items() if c['maxChunkSize'] == size and 'reuse' not in c]
        first = choose(candidates, rates, [0, 1, 2])
        five = choose([n for n in candidates if n != first], rates, [1, 0, 2])
        selected[str(size)] = dict(first=first, five=five)
        finalists.update([incumbent(size), first, five])
    result = dict(protocolHash=digest(PROTOCOL), implementationHash=PROTOCOL['implementationHash'],
        questions=len(qs['development']), sources=len(next(iter(geom.values()))), selected=selected,
        validationConfigurations=[n for n in CONFIGS if n in finalists],
        rates=BASE['summarize'](values['development'], qs['development']), files=files,
        sharedVectorChecks=checks, geometry=SIZES['geometry']([geom], CONFIGS))
    path = ROOT / 'selection.json'
    if path.exists():
        assert json.loads(path.read_bytes()) == result, 'Frozen selection changed'
    else:
        path.write_text(json.dumps(result, indent=2)+'\n', encoding='utf8')
    print('Frozen development selection:', json.dumps(selected), flush=True)
    for n, row in rates.items():
        print(n, np.round(row*[100,100,100,1,1], 2).tolist())


def pairs(selection):
    pairs = []
    for size, nominees in selection['selected'].items():
        for name in nominees.values():
            pairs.append((incumbent(int(size)), name))
            if int(size) != 512:
                pairs.append((incumbent(512), name))
    for objective in ('first', 'five'):
        a = selection['selected']['512'][objective]
        for size in ('768', '1024'):
            pairs.append((a, selection['selected'][size][objective]))
    return list(dict.fromkeys(pairs))


def summary(values, questions, old, selection):
    comparisons = []
    for before, after in pairs(selection):
        modes = {}
        for mode in MODES:
            a, b = values[before][mode], values[after][mode]
            modes[mode] = dict(delta=BASE['macro'](b-a, questions)[0].tolist(), ci95=BASE['interval'](b-a, questions),
                gainedFirst=int(((a[:, 0] == 0) & (b[:, 0] == 1)).sum()), lostFirst=int(((a[:, 0] == 1) & (b[:, 0] == 0)).sum()),
                gainedFive=int(((a[:, 1] == 0) & (b[:, 1] == 1)).sum()), lostFive=int(((a[:, 1] == 1) & (b[:, 1] == 0)).sum()))
        comparisons.append(dict(before=before, after=after, modes=modes))
    recovery = {}
    for mode in MODES:
        lost = (old['before'][mode][:, 1] == 1) & (old['scoped'][mode][:, 1] == 0)
        recovery[mode] = dict(scopeLostFive=int(lost.sum()), recovered={n: int((m[mode][lost, 1] == 1).sum()) for n, m in values.items()})
    return dict(questions=len(questions), questionSources=len({q[1] for q in questions}),
                rates=BASE['summarize'](values, questions), comparisons=comparisons, recovery=recovery)


def examples_for(fold, values, raw, selection):
    cases = []
    for size in PROTOCOL['chunkTargets']:
        before = incumbent(size)
        for objective, after in selection['selected'][str(size)].items():
            metric = 0 if objective == 'first' else 1
            for mode in MODES:
                a, b = values[before][mode], values[after][mode]
                for gain in (True, False):
                    ids = np.flatnonzero((b[:, metric] > a[:, metric]) if gain else (b[:, metric] < a[:, metric]))
                    for i in ids[:2]:
                        def shown(name):
                            run = raw[name][0]
                            return [{k: run['views'][j][k] for k in ('source', 'ranges', 'tokens', 'text')}
                                    for j in run['questions'][i]['hits'][mode]]
                        q = raw[before][0]['questions'][i]
                        cases.append(dict(fold=fold, before=before, after=after, objective=objective, mode=mode, gain=gain,
                            id=BASE['identity'](q), question=q['text'], references=q.get('references', [q.get('ranges')]),
                            baseline=shown(before), candidate=shown(after)))
    return cases


def report():
    selection = json.loads((ROOT / 'selection.json').read_bytes())
    assert selection['protocolHash'] == digest(PROTOCOL) and selection['implementationHash'] == PROTOCOL['implementationHash']
    names = selection['validationConfigurations']
    result = dict(protocol=PROTOCOL, selection=selection, fields=FIELDS, scopes={}, files={})
    questions, groups, examples, checks = [], [], [], 0
    combined, historical = [collections.defaultdict(lambda: collections.defaultdict(list)) for _ in range(2)]
    for fold in PROTOCOL['folds']:
        qs, values, geom, raw, old, files, count = load(fold, names)
        if fold == 'development':
            assert all(files[n] == selection['files'][n] for n in names)
        result['files'][fold] = files
        groups.append(geom)
        checks += count
        for scope, ids in qs.items():
            result['scopes'][scope] = summary(values[scope], ids, old[scope], selection)
            result['scopes'][scope]['sources'] = len(next(iter(geom.values())))
            if scope == fold and fold != 'development':
                questions.extend(ids)
                for source, target in [(values[scope], combined), (old[scope], historical)]:
                    for name, modes in source.items():
                        for mode, rows in modes.items():
                            target[name][mode].append(rows)
        if fold != 'development':
            examples.extend(examples_for(fold, values[fold], raw, selection))
        print('Graded', fold, len(qs[fold]), 'questions', flush=True)
    assert len(questions) == len(set(questions))
    stack = lambda data: {n: {m: np.vstack(rows) for m, rows in modes.items()} for n, modes in data.items()}
    values, old = stack(combined), stack(historical)
    result['validation'] = summary(values, questions, old, selection)
    result['validation']['sources'] = sum(len(next(iter(g.values()))) for g in groups[1:])
    by_source = {g['source']: g for group in groups[1:] for g in group[incumbent(512)]}
    result['validationSubsets'] = {}
    for label, present in [('nativeHeadings', True), ('noNativeHeadings', False)]:
        ix = [i for i, q in enumerate(questions) if bool(by_source[q[1]]['nativeHeadings']) == present]
        subset = lambda data: {n: {m: rows[ix] for m, rows in modes.items()} for n, modes in data.items()}
        result['validationSubsets'][label] = summary(subset(values), [questions[i] for i in ix], subset(old), selection)
    result['geometry'] = SIZES['geometry'](groups, names)
    usage = [json.loads(f.read_bytes()) for f in sorted((ROOT / 'executions').glob('*.json'))]
    assert all(u['stamp']['protocolHash'] == digest(PROTOCOL) for u in usage)
    result['usage'] = [dict(started=u['started'], completed=u['completed'], args=u['args'],
        apiRequests=sum(s['apiRequests'] for s in u['replayStats']), apiInputTokens=sum(s['apiInputTokens'] for s in u['replayStats'])) for u in usage]
    new = sum('reuse' not in CONFIGS[n] for n in names)
    validation_searches = sum(v['questions'] for k, v in result['scopes'].items() if k != 'development')*len(MODES)
    result['integrity'] = dict(semanticCompanionIdentical=True, sharedVectorChecks=checks,
        referenceRetrievalIdentical=True,
        developmentSharedVectorChecks=selection['sharedVectorChecks'],
        comparedQuestions=sum(result['scopes'][f]['questions'] for f in PROTOCOL['folds']),
        newPublicSearches=selection['questions']*len(MODES)*sum('reuse' not in c for c in CONFIGS.values())+validation_searches*new,
        referenceReplaySearches=(selection['questions']*len(MODES)+validation_searches)*sum('reuse' in c for c in CONFIGS.values()),
        apiRequests=sum(u['apiRequests'] for u in result['usage']), apiInputTokens=sum(u['apiInputTokens'] for u in result['usage']))
    output = HERE / 'results/2026-11-30-headed-thresholds.json'
    output.write_text(json.dumps(result, indent=2)+'\n', encoding='utf8')
    (ROOT / 'examples.json').write_text(json.dumps(examples, indent=2)+'\n', encoding='utf8')
    for name, modes in result['validation']['rates'].items():
        print(name, {m: np.round(np.asarray(v['macro'])*[100,100,100,1,1], 2).tolist() for m, v in modes.items()})
    print('Wrote', output)


if __name__ == '__main__':
    assert len(sys.argv) == 2 and sys.argv[1] in ('select', 'report')
    {'select': select, 'report': report}[sys.argv[1]]()
