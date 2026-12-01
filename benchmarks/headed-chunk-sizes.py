"""Compare larger chunk targets at a matched reading ceiling, retaining scope controls."""
import collections
import hashlib
import json
import runpy
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE / '.cache/headed-chunk-sizes'
PARENT = HERE / '.cache/headed-scopes'
PROTOCOL = json.loads((HERE / 'headed-chunk-sizes-protocol.json').read_bytes())
PARENT_PROTOCOL = json.loads((HERE / 'headed-scopes-protocol.json').read_bytes())
RUNTIMES = json.loads((HERE / 'headed-scopes-runtimes.json').read_bytes())
BASE = runpy.run_path(str(HERE / 'structural-merge-budget.py'))
FIELDS = PROTOCOL['metrics']
CONFIGS = {c['name']: c for c in PROTOCOL['configurations']}
MODES = ['dense', 'default']
PAIRS = [(s+a, s+b) for s in ('blocks', 'semantic') for a, b in [
    ('512-read512', '512-read1024'), ('512-read1024', '768-read1024'),
    ('512-read1024', '1024-read1024'), ('768-read1024', '1024-read1024'),
    ('512-read512', '768-read1024'), ('512-read512', '1024-read1024')]]


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def load(fold):
    docs = BASE['sources'](fold)
    questions, labels, values, geometry, raw, files = {}, {}, {}, {}, {}, {}
    sources = None
    for name, config in CONFIGS.items():
        reused = 'reuse' in config
        path = (PARENT if reused else ROOT) / fold / (config.get('reuse', name)+'.json.gz')
        data = BASE['zipped'](path)
        expected = next(c for c in PARENT_PROTOCOL['configurations'] if c['name'] == config['reuse']) if reused else config
        assert data['config'] == expected
        if reused:
            assert expected['strategy'] == config['strategy'] and expected['maxChunkSize'] == config['maxChunkSize']
            assert config['maxPassageSize'] == PARENT_PROTOCOL['maxPassageSize']
        stamp = data['stamp']
        assert stamp['implementationHash'] == PROTOCOL['implementationHash'] == RUNTIMES['scoped']['implementationHash']
        assert stamp['protocolHash'] == digest(PARENT_PROTOCOL if reused else PROTOCOL)
        assert stamp['model'] == PROTOCOL['model'] and stamp['dimension'] == PROTOCOL['dimensions'] and not stamp['smoke']
        geom = data['geometry']
        assert len(geom) == len(docs) == len({g['source'] for g in geom})
        for g in geom:
            assert g['sourceHash'] == docs[g['source']]['hash']
        identities = [(g['source'], g['domain'], g['format'], g['rawHash'], g['sourceHash']) for g in geom]
        sources = sources or identities
        assert identities == sources
        geometry[name], raw[name] = geom, data['runs']
        files[name] = dict(path=str(path.relative_to(HERE)), sha256=hashlib.sha256(path.read_bytes()).hexdigest(), reused=reused)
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
    # Raising only the reading ceiling must leave both layouts' core geometry unchanged.
    for strategy in ('blocks', 'semantic'):
        assert [g['cores'] for g in geometry[strategy+'512-read512']] == [g['cores'] for g in geometry[strategy+'512-read1024']]
    def companion(name):
        return [[c for c in g['cores'] if c['layout'] == 'blocks'] for g in geometry[name]]
    for target in (768, 1024):
        assert companion('semantic512-read1024') == companion(f'semantic{target}-read1024')
    # The old unscoped runtime is used only to identify the previously lost questions.
    old = {}
    for strategy in ('blocks', 'semantic'):
        data = BASE['zipped'](PARENT / fold / (strategy+'512-before.json.gz'))
        assert data['stamp']['implementationHash'] == RUNTIMES['before']['implementationHash']
        assert data['stamp']['protocolHash'] == digest(PARENT_PROTOCOL)
        for run in data['runs']:
            scope = run['scope']
            assert labels[scope] == [{k: v for k, v in q.items() if k != 'hits'} for q in run['questions']]
            old.setdefault(scope, {})[strategy] = BASE['grade'](run, docs)
    return questions, values, geometry, raw, old, files


def comparisons(values, questions):
    results = []
    for before, after in PAIRS:
        modes = {}
        for mode in MODES:
            a, b = values[before][mode], values[after][mode]
            modes[mode] = dict(delta=BASE['macro'](b-a, questions)[0].tolist(), ci95=BASE['interval'](b-a, questions),
                gainedFirst=int(((a[:, 0] == 0) & (b[:, 0] == 1)).sum()), lostFirst=int(((a[:, 0] == 1) & (b[:, 0] == 0)).sum()),
                gainedFive=int(((a[:, 1] == 0) & (b[:, 1] == 1)).sum()), lostFive=int(((a[:, 1] == 1) & (b[:, 1] == 0)).sum()))
        results.append(dict(before=before, after=after, modes=modes))
    return results


def recovery(values, old):
    result = {}
    for strategy in ('blocks', 'semantic'):
        result[strategy] = {}
        for mode in MODES:
            initial, scoped = old[strategy][mode], values[strategy+'512-read512'][mode]
            lost = (initial[:, 1] == 1) & (scoped[:, 1] == 0)
            result[strategy][mode] = dict(scopeLostFive=int(lost.sum()), recovered={
                name: int((rows[mode][lost, 1] == 1).sum()) for name, rows in values.items() if CONFIGS[name]['strategy'] == strategy})
    return result


def summary(values, questions, old):
    return dict(questions=len(questions), questionSources=len({q[1] for q in questions}),
                rates=BASE['summarize'](values, questions), comparisons=comparisons(values, questions),
                recovery=recovery(values, old))


def geometry(groups, names=None):
    result = {}
    for name in names or CONFIGS:
        docs = [g for group in groups for g in group[name]]
        layouts = collections.defaultdict(list)
        for g in docs:
            for c in g['cores']:
                layouts[c['layout']].append(c['tokens'])
        stats = {}
        for layout, sizes in layouts.items():
            a = np.asarray(sizes)
            stats[layout] = dict(chunks=len(a), mean=float(a.mean()), median=float(np.median(a)),
                p90=float(np.quantile(a, .9)), p95=float(np.quantile(a, .95)), maximum=int(a.max()),
                below256=int((a < 256).sum()), below512=int((a < 512).sum()), below64=int((a < 64).sum()))
        result[name] = dict(sources=len(docs), chunks=sum(s['chunks'] for s in stats.values()), layouts=stats,
            embeddingInputs=sum(g['embeddingInputs'] for g in docs), embeddingTokens=sum(g['embeddingTokens'] for g in docs),
            indexEmbeddings=sum(g['indexEmbeddings'] for g in docs), indexEmbeddingTokens=sum(g['indexEmbeddingTokens'] for g in docs))
    return result


def inspected_cases(fold, questions, values, raw):
    out = []
    for strategy in ('blocks', 'semantic'):
        a, b = strategy+'512-read1024', strategy+'1024-read1024'
        for mode in MODES:
            av, bv = values[a][mode], values[b][mode]
            for gain in (True, False):
                ids = np.flatnonzero((bv[:, 1] > av[:, 1]) if gain else (bv[:, 1] < av[:, 1]))
                for i in ids[:2]:
                    def shown(name):
                        run = raw[name][0]
                        return [{k: run['views'][j][k] for k in ('source', 'ranges', 'tokens', 'text')}
                                for j in run['questions'][i]['hits'][mode]]
                    q = raw[a][0]['questions'][i]
                    out.append(dict(fold=fold, id=questions[i], strategy=strategy, mode=mode, gain=gain,
                        question=q['text'], references=q.get('references', [q.get('ranges')]),
                        smaller=shown(a), larger=shown(b)))
    return out


def report():
    result = dict(protocol=PROTOCOL, fields=FIELDS, scopes={}, files={})
    questions, groups, examples = [], [], []
    combined, historical = [collections.defaultdict(lambda: collections.defaultdict(list)) for _ in range(2)]
    for fold in PROTOCOL['folds']:
        qs, values, geom, raw, old, files = load(fold)
        result['files'][fold] = files
        groups.append(geom)
        for scope, ids in qs.items():
            result['scopes'][scope] = summary(values[scope], ids, old[scope])
            result['scopes'][scope]['sources'] = len(next(iter(geom.values())))
            if scope == fold and fold != 'development':
                questions.extend(ids)
                for source, target in [(values[scope], combined), (old[scope], historical)]:
                    for name, modes in source.items():
                        for mode, rows in modes.items():
                            target[name][mode].append(rows)
        if fold != 'development':
            examples.extend(inspected_cases(fold, qs[fold], values[fold], raw))
        print('Graded', fold, len(qs[fold]), 'questions', flush=True)
    assert len(questions) == len(set(questions))
    stack = lambda groups: {name: {mode: np.vstack(rows) for mode, rows in modes.items()} for name, modes in groups.items()}
    values, old = stack(combined), stack(historical)
    result['validation'] = summary(values, questions, old)
    result['validation']['sources'] = sum(len(next(iter(g.values()))) for g in groups[1:])
    by_source = {g['source']: g for group in groups[1:] for g in group['blocks512-read512']}
    result['validationSubsets'] = {}
    for name, present in [('nativeHeadings', True), ('noNativeHeadings', False)]:
        ix = [i for i, q in enumerate(questions) if bool(by_source[q[1]]['nativeHeadings']) == present]
        subset = lambda data: {k: {m: rows[ix] for m, rows in modes.items()} for k, modes in data.items()}
        result['validationSubsets'][name] = summary(subset(values), [questions[i] for i in ix], subset(old))
    result['geometry'] = geometry(groups)
    usage = [json.loads(file.read_bytes()) for file in sorted((ROOT / 'executions').glob('*.json'))]
    assert all(u['stamp']['protocolHash'] == digest(PROTOCOL) for u in usage)
    result['usage'] = [dict(started=u['started'], completed=u['completed'], args=u['args'],
        apiRequests=sum(s['apiRequests'] for s in u['replayStats']),
        apiInputTokens=sum(s['apiInputTokens'] for s in u['replayStats'])) for u in usage]
    searches = sum(s['questions'] for s in result['scopes'].values())*len(MODES)
    result['integrity'] = dict(implementationHash=PROTOCOL['implementationHash'], protocolHash=digest(PROTOCOL),
        comparedQuestions=sum(result['scopes'][f]['questions'] for f in PROTOCOL['folds']),
        newPublicSearches=searches*sum('reuse' not in c for c in CONFIGS.values()),
        reusedPublicSearches=searches*sum('reuse' in c for c in CONFIGS.values()),
        readerControlCoresIdentical=True, semanticCompanionCoresIdentical=True,
        apiRequests=sum(u['apiRequests'] for u in result['usage']), apiInputTokens=sum(u['apiInputTokens'] for u in result['usage']))
    output = HERE / 'results/2026-11-30-headed-chunk-sizes.json'
    output.write_text(json.dumps(result, indent=2)+'\n', encoding='utf8')
    (ROOT / 'examples.json').write_text(json.dumps(examples, indent=2)+'\n', encoding='utf8')
    published = []
    for gain in (True, False):
        e = next(e for e in examples if e['fold'] == 'confirmation' and e['strategy'] == 'semantic' and
                 e['mode'] == 'default' and e['gain'] == gain)
        published.append({**e, **{side: [{k: v for k, v in h.items() if k != 'text'} for h in e[side]]
                                  for side in ('smaller', 'larger')}})
    (HERE / 'results/2026-11-30-headed-chunk-sizes-examples.json').write_text(
        json.dumps(published, indent=2)+'\n', encoding='utf8')
    for name, modes in result['validation']['rates'].items():
        print(name, {m: np.round(np.asarray(v['macro'])*[100,100,100,1,1], 2).tolist() for m, v in modes.items()})
    print('Wrote', output)


if __name__ == '__main__':
    report()
