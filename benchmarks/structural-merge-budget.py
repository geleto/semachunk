"""Grade literal public-API passages and compare matched structural merge budgets."""
import collections
import gzip
import hashlib
import json
import runpy
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE / '.cache/structural-merge-budget'
PROTOCOL = json.loads((HERE / 'structural-merge-budget-protocol.json').read_bytes())
LIB = runpy.run_path(str(HERE / 'paragraph-ranking.py'))
EV = LIB['ev']
FIELDS = PROTOCOL['metrics']
CONFIGS = [c['name'] for c in PROTOCOL['configurations']]
RESULT = HERE / 'results/2026-11-29-structural-merge-budget.json'


def zipped(file):
    return json.loads(gzip.decompress(file.read_bytes()))


def sources(fold):
    root = HERE / '.cache'
    registry = {**json.loads((root / 'context-mixtures/data/manifest.json').read_bytes()),
                **json.loads((root / 'paragraph-ranking/holdout-data/manifest.json').read_bytes()),
                **json.loads((root / 'passage-reranking/new-data/manifest.json').read_bytes())}
    out = {}
    for key, spec in registry.items():
        if spec['fold'] != fold:
            continue
        directory = (root / 'passage-reranking/new-data' if fold == 'replication' else
                     root / 'paragraph-ranking/holdout-data' if fold == 'holdout' else
                     root / 'context-mixtures' / ('audited-data' if fold == 'fresh' else 'data'))
        for doc in json.loads((directory / (key+'.json')).read_bytes())['docs']:
            assert doc['id'] not in out
            out[doc['id']] = dict(o=EV.ordinals(doc['source']),
                                  hash=hashlib.sha256(doc['source'].encode()).hexdigest())
    return out


def macro(rows, questions):
    domains = collections.defaultdict(list)
    for i, q in enumerate(questions):
        domains[q[0]].append(i)
    by_domain = {k: rows[ix].mean(axis=0) for k, ix in domains.items()}
    return np.mean(list(by_domain.values()), axis=0), by_domain


def grade(run, docs):
    views = run['views']
    for v in views:
        o = docs[v['source']]['o']
        v['ink'] = EV.union((o[a], o[b]) for a, b in v['ranges'])
        v['size'] = EV.size(v['ink'])
        assert v['size'] > 0
    equivalent = collections.defaultdict(list)
    if run['scope'] == 'shared-holdout':
        for q in run['questions']:
            prompt = q['text'].casefold().strip()
            if q['source'] in LIB['SHARED_HOLDOUT_PROMPTS'].get(prompt, ()):
                equivalent[prompt].extend((q['source'], r) for r in q['references'])
        assert {p: {s for s, _ in group} for p, group in equivalent.items()} == LIB['SHARED_HOLDOUT_PROMPTS']
    rows = collections.defaultdict(list)
    for q in run['questions']:
        refs = [(q['source'], r) for r in q.get('references', [q.get('ranges')])]
        refs.extend((a['source'], a['ranges']) for a in q.get('alternativeSources', []))
        prompt = q['text'].casefold().strip()
        if q['source'] in LIB['SHARED_HOLDOUT_PROMPTS'].get(prompt, ()):
            refs.extend((s, r) for s, r in equivalent.get(prompt, ()) if s != q['source'])
        references = []
        for source, spans in refs:
            o = docs[source]['o']
            ref = EV.union((o[a], o[b]) for a, b in spans)
            assert EV.size(ref) > 0
            references.append((source, ref))
        for mode, hits in q['hits'].items():
            shown = [views[i] for i in hits]
            head = shown[0]
            first = five = 0
            f1 = 0.
            for owner, ref in references:
                size = EV.size(ref)
                one = EV.size(EV.intersect(head['ink'], ref)) if head['source'] == owner else 0
                all_ink = EV.union(r for v in shown if v['source'] == owner for r in v['ink'])
                first = max(first, int(one == size))
                five = max(five, int(EV.size(EV.intersect(all_ink, ref)) == size))
                f1 = max(f1, 2*one/(size+head['size']))
            rows[mode].append([first, five, f1, head['tokens'], sum(v['tokens'] for v in shown)])
    return {k: np.asarray(v) for k, v in rows.items()}


def identity(q):
    return q['domain'], q['source'], q['id']


def fingerprint(run):
    return {mode: [[(run['views'][i]['source'], run['views'][i]['raw'], run['views'][i]['text'])
                    for i in q['hits'][mode]] for q in run['questions']] for mode in ('dense', 'default')}


def load(fold):
    docs = sources(fold)
    observations, questions, geometries, raw = {}, {}, {}, {}
    stamp = None
    for name in CONFIGS:
        data = zipped(ROOT / fold / (name+'.json.gz'))
        assert not data['stamp']['smoke']
        stamp = stamp or data['stamp']
        assert stamp == data['stamp']
        assert len(data['geometry']) == len(docs)
        for g in data['geometry']:
            assert g['sourceHash'] == docs[g['source']]['hash']
        geometries[name] = data['geometry']
        raw[name] = data['runs']
        for run in data['runs']:
            scope = run['scope']
            ids = [identity(q) for q in run['questions']]
            assert len(ids) == len(set(ids))
            questions.setdefault(scope, ids)
            assert questions[scope] == ids
            observations.setdefault(scope, {})[name] = grade(run, docs)
    # The extra cap cannot affect blocks at the same or smaller chunk budget.
    a, b = 'blocks256-cap256', 'blocks256-single'
    assert [g['cores'] for g in geometries[a]] == [g['cores'] for g in geometries[b]]
    assert [fingerprint(r) for r in raw[a]] == [fingerprint(r) for r in raw[b]]
    for scope in observations:
        for mode in ('dense', 'default'):
            assert np.array_equal(observations[scope][a][mode], observations[scope][b][mode])
    return questions, observations, geometries, raw, stamp


def select():
    questions, values, _, _, stamp = load('development')
    qs, vals = questions['development'], values['development']
    rates = {k: macro(v['dense'], qs)[0] for k, v in vals.items()}
    eligible = [k for k in CONFIGS if k.startswith('blocks') and k.endswith('-single')]
    objective = {k: float(rates[k][:2].mean()) for k in eligible}
    near = [k for k in eligible if objective[k] >= max(objective.values())-.0015]
    winner = min(near, key=lambda k: int(k.split('-')[0].removeprefix('blocks')))
    selection = dict(selected=winner, questions=len(qs), stamp=stamp, objective=objective,
                     rates={k: v.tolist() for k, v in rates.items()})
    (ROOT / 'selection.json').write_text(json.dumps(selection, indent=2)+'\n', encoding='utf8')
    print('Development-only single-budget nominee:', winner)
    for k, v in rates.items():
        print(k, np.round(v*np.array([100,100,100,1,1]), 2).tolist())


def interval(delta, questions):
    """Paired source-cluster bootstrap: retain all a source's questions together."""
    rng = np.random.default_rng(20261129)
    clusters = collections.defaultdict(lambda: collections.defaultdict(list))
    for i, (domain, source, _) in enumerate(questions):
        clusters[domain][source].append(i)
    sampled = []
    for groups in clusters.values():
        totals = np.stack([delta[ix].sum(axis=0) for ix in groups.values()])
        counts = np.array([len(ix) for ix in groups.values()])
        weights = rng.multinomial(len(groups), np.full(len(groups), 1/len(groups)), size=2000)
        sampled.append((weights@totals)/(weights@counts)[:, None])
    return np.quantile(np.mean(sampled, axis=0), [.025, .975], axis=0).T.tolist()


def summarize(values, questions):
    result = {}
    for name, modes in values.items():
        result[name] = {}
        for mode, rows in modes.items():
            mean, domains = macro(rows, questions)
            result[name][mode] = dict(macro=mean.tolist(),
                                      domains={d: v.tolist() for d, v in domains.items()})
    return result


def comparisons(values, questions, selection):
    pairs = [(f'{k}-cap256', f'{k}-single') for k in ('blocks256', 'blocks384', 'blocks512', 'semantic512')]
    pairs.append(('blocks256-cap256', selection))
    result = []
    for base, candidate in pairs:
        modes = {}
        for mode in ('dense', 'default'):
            a, b = values[base][mode], values[candidate][mode]
            modes[mode] = dict(delta=macro(b-a, questions)[0].tolist(), ci95=interval(b-a, questions),
                               gainedFirst=int(((b[:,0] == 1) & (a[:,0] == 0)).sum()),
                               lostFirst=int(((a[:,0] == 1) & (b[:,0] == 0)).sum()),
                               gainedFive=int(((b[:,1] == 1) & (a[:,1] == 0)).sum()),
                               lostFive=int(((a[:,1] == 1) & (b[:,1] == 0)).sum()))
        result.append(dict(baseline=base, candidate=candidate, modes=modes))
    return result


def geometry(groups):
    result = {}
    for config in CONFIGS:
        docs = [g for group in groups for g in group[config]]
        cores = [c for g in docs for c in g['cores']]
        tokens = np.asarray([c['tokens'] for c in cores])
        result[config] = dict(sources=len(docs), chunks=len(cores),
            chunksByLayout=dict(collections.Counter(c['layout'] for c in cores)),
            coreTokensMean=float(tokens.mean()), coreTokensMedian=float(np.median(tokens)),
            coresBelow64=int((tokens < 64).sum()),
            indexEmbeddings=sum(g['indexEmbeddings'] for g in docs),
            indexEmbeddingTokens=sum(g['indexEmbeddingTokens'] for g in docs),
            embeddingInputs=sum(g['embeddingInputs'] for g in docs),
            embeddingTokens=sum(g['embeddingTokens'] for g in docs))
    return result


def verify_frozen_baseline(raw):
    checked = 0
    base = HERE / '.cache/passage-reranking'
    for strategy, config in [('blocks', 'blocks256-cap256'), ('semantic', 'semantic512-cap256')]:
        for run in raw[config]:
            for mode, directory in [('dense', base), ('default', base/'hybrid-shortlists')]:
                ref = zipped(directory/(run['scope']+'-shortlist.json.gz'))
                expected = {(q['id'][1], q['id'][2]): q for q in ref['questions']}
                assert len(expected) == len(run['questions'])
                for q in run['questions']:
                    gold = expected[(q['source'], q['id'])]
                    actual = [(run['views'][h]['source'], run['views'][h]['raw'],
                               run['views'][h]['text'], run['views'][h]['tokens']) for h in q['hits'][mode]]
                    wanted = []
                    for h in gold['lists'][strategy][:5]:
                        v = ref['views'][h[0]]
                        wanted.append((v['source'], v['raw'], ref['passages'][v['text']], v['tokens']))
                    assert actual == wanted, (strategy, run['scope'], mode, q['source'], q['id'])
                    checked += 1
    return checked


def report():
    selection = json.loads((ROOT / 'selection.json').read_bytes())
    result = dict(protocol=PROTOCOL, selection=selection, fields=FIELDS, scopes={})
    combined_questions, combined, geometries, examples = [], collections.defaultdict(lambda: collections.defaultdict(list)), [], []
    frozen_baseline_checks = 0
    for fold in PROTOCOL['folds']:
        questions, values, geom, raw, stamp = load(fold)
        assert stamp == selection['stamp']
        geometries.append(geom)
        if fold == 'replication':
            frozen_baseline_checks = verify_frozen_baseline(raw)
        for scope, qs in questions.items():
            result['scopes'][scope] = dict(questions=len(qs), sources=len(geom[CONFIGS[0]]),
                rates=summarize(values[scope], qs), comparisons=comparisons(values[scope], qs, selection['selected']))
            if scope == fold and fold != 'development':
                combined_questions.extend(qs)
                for name, modes in values[scope].items():
                    for mode, rows in modes.items():
                        combined[name][mode].append(rows)
        # Preserve examples of each direction, taking the first cases in frozen source order.
        if fold != 'development':
            for kind in ('blocks512', 'semantic512'):
                a, b = [raw[kind+suffix][0] for suffix in ('-cap256', '-single')]
                for mode in ('dense', 'default'):
                    av, bv = [values[fold][kind+suffix][mode] for suffix in ('-cap256', '-single')]
                    for gain in (True, False):
                        ids = np.flatnonzero((bv[:,0] > av[:,0]) if gain else (bv[:,0] < av[:,0]))
                        for i in ids[:2]:
                            def shown(r):
                                return [dict(source=r['views'][j]['source'], text=r['views'][j]['text'],
                                             ranges=r['views'][j]['ranges'], tokens=r['views'][j]['tokens'])
                                        for j in r['questions'][i]['hits'][mode][:1]]
                            q = a['questions'][i]
                            examples.append(dict(fold=fold, kind=kind, mode=mode, gain=gain, id=identity(q),
                                question=q['text'], references=q['references'], capped=shown(a), single=shown(b)))
        print('Graded', fold, len(questions[fold]), 'questions', flush=True)
    assert len(combined_questions) == len(set(combined_questions))
    rows = {k: {m: np.vstack(v) for m, v in modes.items()} for k, modes in combined.items()}
    result['validation'] = dict(questions=len(combined_questions),
        sources=sum(len(group[CONFIGS[0]]) for group in geometries[1:]),
        questionSources=len({q[1] for q in combined_questions}),
        rates=summarize(rows, combined_questions), comparisons=comparisons(rows, combined_questions, selection['selected']))
    result['geometry'] = geometry(geometries)
    result['integrity'] = dict(blocks256Identical=True,
        comparedQuestions=sum(result['scopes'][fold]['questions'] for fold in PROTOCOL['folds']),
        publicSearches=sum(s['questions'] for s in result['scopes'].values())*len(CONFIGS)*2,
        frozenBaselineTopFives=frozen_baseline_checks,
        implementationHash=selection['stamp']['implementationHash'], protocolHash=selection['stamp']['protocolHash'])
    RESULT.write_text(json.dumps(result, indent=2)+'\n', encoding='utf8')
    (ROOT / 'examples.json').write_text(json.dumps(examples, indent=2)+'\n', encoding='utf8')
    print('Validation:', len(combined_questions), 'distinct questions')
    for name, modes in result['validation']['rates'].items():
        print(name, {m: np.round(np.asarray(v['macro'])*[100,100,100,1,1], 2).tolist() for m, v in modes.items()})
    print('Wrote', RESULT)


if __name__ == '__main__':
    assert len(sys.argv) == 2 and sys.argv[1] in ('select', 'report')
    {'select': select, 'report': report}[sys.argv[1]]()
