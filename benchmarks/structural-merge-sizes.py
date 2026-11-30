"""Select structural merge sizes on development and evaluate frozen finalists."""
import collections
import hashlib
import json
import runpy
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
BASE = runpy.run_path(str(HERE/'structural-merge-budget.py'))
ROOT = HERE/'.cache/structural-merge-sizes'
PROTOCOL = json.loads((HERE/'structural-merge-sizes-protocol.json').read_bytes())
CONFIGS = {c['name']: c for c in PROTOCOL['configurations']}
REFERENCES = set(PROTOCOL['reuseConfigurations'])
PARENT = HERE/'.cache'/PROTOCOL['reuseStudy']
RESULT = HERE/'results/2026-11-30-structural-merge-sizes.json'
zipped, grade, macro, interval, summarize = [BASE[k] for k in ('zipped', 'grade', 'macro', 'interval', 'summarize')]


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


PROTOCOL_HASH = digest(PROTOCOL)
PARENT_HASH = digest(BASE['PROTOCOL'])


def limit(name):
    return CONFIGS[name]['maxStructuralMergeSize'] or 512


def load(fold, names):
    docs = BASE['sources'](fold)
    questions, targets, values, geometry, raw, files = {}, {}, {}, {}, {}, {}
    stamp = None
    for name in names:
        path = (PARENT if name in REFERENCES else ROOT)/fold/(name+'.json.gz')
        data = zipped(path)
        assert data['config'] == CONFIGS[name]
        actual = data['stamp']
        assert actual['protocolHash'] == (PARENT_HASH if name in REFERENCES else PROTOCOL_HASH)
        current = dict(actual, protocolHash=PROTOCOL_HASH)
        stamp = stamp or current
        assert stamp == current and not actual['smoke']
        assert len(data['geometry']) == len(docs)
        for g in data['geometry']:
            assert g['sourceHash'] == docs[g['source']]['hash']
        geometry[name] = data['geometry']
        raw[name] = data['runs']
        files[name] = dict(path=str(path.relative_to(HERE)), sha256=hashlib.sha256(path.read_bytes()).hexdigest(), reused=name in REFERENCES)
        for run in data['runs']:
            scope = run['scope']
            ids = [BASE['identity'](q) for q in run['questions']]
            assert len(ids) == len(set(ids))
            questions.setdefault(scope, ids)
            assert questions[scope] == ids
            evidence = [{k: q.get(k) for k in ('text', 'references', 'ranges', 'alternativeSources')} for q in run['questions']]
            targets.setdefault(scope, evidence)
            assert targets[scope] == evidence, 'Query text or accepted evidence changed'
            values.setdefault(scope, {})[name] = grade(run, docs)
    return questions, values, geometry, raw, stamp, files


def choose(names, rates, objectives):
    best = max(objectives[n] for n in names)
    near = [n for n in names if objectives[n] >= best-PROTOCOL['selection']['tieTolerance']]
    return min(near, key=lambda n: (limit(n) != 256, rates[n][3], abs(limit(n)-256), limit(n)))


def select():
    qs, values, geometry, _, stamp, files = load('development', list(CONFIGS))
    rates = {n: macro(v['dense'], qs['development'])[0] for n, v in values['development'].items()}
    selected = {}
    validation = set(REFERENCES)
    for strategy in ('blocks', 'semantic'):
        names = [n for n, c in CONFIGS.items() if c['strategy'] == strategy]
        objective = {n: float(rates[n][:2].mean() if strategy == 'blocks' else rates[n][1]) for n in names}
        nominee = choose(names, rates, objective)
        available = [n for n in names if n not in REFERENCES]
        finalists = []
        for _ in range(2):
            best = choose(available, rates, objective)
            finalists.append(best)
            available.remove(best)
        validation.update(finalists)
        selected[strategy] = dict(nominee=nominee, newFinalists=finalists, objective=objective)
    result = dict(stamp=stamp, questions=len(qs['development']), sources=len(next(iter(geometry.values()))),
        selected=selected, validationConfigurations=[n for n in CONFIGS if n in validation],
        rates=summarize(values['development'], qs['development']), files=files)
    ROOT.mkdir(exist_ok=True)
    (ROOT/'selection.json').write_text(json.dumps(result, indent=2)+'\n', encoding='utf8')
    for strategy, choice in selected.items():
        print(strategy, 'nominee:', choice['nominee'], 'new validation values:', choice['newFinalists'])
    for name, row in rates.items():
        print(name, np.round(row*[100, 100, 100, 1, 1], 2).tolist())


def comparisons(values, qs):
    result = []
    for name, c in CONFIGS.items():
        if name not in values or limit(name) == 256:
            continue
        base = c['strategy']+'512-cap256'
        modes = {}
        for mode in ('dense', 'default'):
            a, b = values[base][mode], values[name][mode]
            d = b-a
            modes[mode] = dict(delta=macro(d, qs)[0].tolist(), ci95=interval(d, qs),
                gainedFirst=int(((b[:, 0] == 1) & (a[:, 0] == 0)).sum()),
                lostFirst=int(((a[:, 0] == 1) & (b[:, 0] == 0)).sum()),
                gainedFive=int(((b[:, 1] == 1) & (a[:, 1] == 0)).sum()),
                lostFive=int(((a[:, 1] == 1) & (b[:, 1] == 0)).sum()))
        result.append(dict(baseline=base, candidate=name, modes=modes))
    return result


def geometry_summary(groups, names):
    result = {}
    for name in names:
        docs = [d for group in groups for d in group[name]]
        cores = [c for d in docs for c in d['cores']]
        tokens = np.asarray([c['tokens'] for c in cores])
        result[name] = dict(sources=len(docs), chunks=len(cores),
            chunksByLayout=dict(collections.Counter(c['layout'] for c in cores)),
            coreTokensMean=float(tokens.mean()), coreTokensMedian=float(np.median(tokens)),
            coresBelow64=int((tokens < 64).sum()),
            **{k: sum(d[k] for d in docs) for k in ('indexEmbeddings', 'indexEmbeddingTokens', 'embeddingInputs', 'embeddingTokens')})
    return result


def report():
    selection = json.loads((ROOT/'selection.json').read_bytes())
    finalists = selection['validationConfigurations']
    output = dict(completedDate='2026-11-30', protocol=PROTOCOL, selection=selection,
                  fields=PROTOCOL['metrics'], scopes={}, files={})
    pooled_qs, pooled, geometries = [], collections.defaultdict(lambda: collections.defaultdict(list)), []
    new_searches = reused_searches = 0
    development_geometry = None
    examples = []
    for fold in PROTOCOL['folds']:
        names = list(CONFIGS) if fold == 'development' else finalists
        qs, values, geometry, raw, stamp, files = load(fold, names)
        assert stamp == selection['stamp']
        output['files'][fold] = files
        if fold == 'development':
            development_geometry = geometry_summary([geometry], names)
        else:
            geometries.append(geometry)
        for scope, ids in qs.items():
            output['scopes'][scope] = dict(questions=len(ids), sources=len(next(iter(geometry.values()))),
                rates=summarize(values[scope], ids), comparisons=comparisons(values[scope], ids))
            new_searches += len(ids)*2*sum(n not in REFERENCES for n in names)
            reused_searches += len(ids)*2*sum(n in REFERENCES for n in names)
            if scope == fold and fold != 'development':
                pooled_qs.extend(ids)
                for n, modes in values[scope].items():
                    for mode, rows in modes.items():
                        pooled[n][mode].append(rows)
        if fold != 'development':
            for strategy, choice in selection['selected'].items():
                candidate = choice['newFinalists'][0]
                base = strategy+'512-cap256'
                a, b = raw[base][0], raw[candidate][0]
                for mode in ('dense', 'default'):
                    av, bv = values[fold][base][mode], values[fold][candidate][mode]
                    for gain in (True, False):
                        changes = np.flatnonzero(bv[:, 1] > av[:, 1] if gain else bv[:, 1] < av[:, 1])
                        for i in changes[:2]:
                            def shown(run):
                                return [{k: run['views'][h][k] for k in ('source', 'ranges', 'tokens', 'text')}
                                        for h in run['questions'][i]['hits'][mode]]
                            q = a['questions'][i]
                            examples.append(dict(fold=fold, mode=mode, candidate=candidate, gain=gain,
                                id=BASE['identity'](q), question=q['text'], references=q['references'],
                                baseline=shown(a), changed=shown(b)))
        print('Graded', fold, len(qs[fold]), 'questions;', len(names), 'configurations', flush=True)
    assert len(pooled_qs) == len(set(pooled_qs))
    pooled = {n: {mode: np.vstack(rows) for mode, rows in modes.items()} for n, modes in pooled.items()}
    output['validation'] = dict(questions=len(pooled_qs),
        sources=sum(len(next(iter(g.values()))) for g in geometries), questionSources=len({q[1] for q in pooled_qs}),
        rates=summarize(pooled, pooled_qs), comparisons=comparisons(pooled, pooled_qs))
    output['geometry'] = dict(development=development_geometry, validation=geometry_summary(geometries, finalists))
    # Reused references must reproduce the preceding report's evidence metrics exactly.
    parent_result = json.loads((HERE/'results/2026-11-29-structural-merge-budget.json').read_bytes())
    for scope, data in output['scopes'].items():
        for name in REFERENCES:
            assert data['rates'][name] == parent_result['scopes'][scope]['rates'][name]
    for name in REFERENCES:
        assert output['validation']['rates'][name] == parent_result['validation']['rates'][name]
    output['integrity'] = dict(implementationHash=selection['stamp']['implementationHash'],
        protocolHash=PROTOCOL_HASH, parentProtocolHash=PARENT_HASH, reusedReferenceMetricsIdentical=True,
        newPublicSearches=new_searches, reusedPublicSearches=reused_searches,
        questions=sum(output['scopes'][f]['questions'] for f in PROTOCOL['folds']))
    executions = [json.loads(p.read_bytes()) for p in (ROOT/'executions').glob('*.json')]
    output['precomputation'] = {k: sum(b[k] for e in executions for b in e['replayStats'])
                                for k in ('apiRequests', 'apiInputs', 'apiInputTokens')}
    RESULT.write_text(json.dumps(output, indent=2)+'\n', encoding='utf8')
    (ROOT/'examples.json').write_text(json.dumps(examples, indent=2)+'\n', encoding='utf8')
    for n, modes in output['validation']['rates'].items():
        print(n, {m: np.round(np.asarray(v['macro'])*[100,100,100,1,1], 2).tolist() for m, v in modes.items()})
    print('Wrote', RESULT)


if __name__ == '__main__':
    assert len(sys.argv) == 2 and sys.argv[1] in ('select', 'report')
    {'select': select, 'report': report}[sys.argv[1]]()
