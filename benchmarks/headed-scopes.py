"""Grade matched public-API passages for authored merge scopes, without size tuning."""
import collections
import hashlib
import json
import runpy
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE / '.cache/headed-scopes'
PROTOCOL = json.loads((HERE / 'headed-scopes-protocol.json').read_bytes())
LIB = runpy.run_path(str(HERE / 'structural-merge-budget.py'))
FIELDS = PROTOCOL['metrics']
CONFIGS = [c['name'] for c in PROTOCOL['configurations']]
PROFILES = ['blocks256', 'blocks512', 'semantic512']
MODES = ['dense', 'default']
PAIRS = [(p+'-'+a, p+'-'+b) for p in PROFILES
         for a, b in [('before', 'ownership'), ('ownership', 'scoped'), ('before', 'scoped')]]
RESULT = HERE / 'results/2026-11-30-headed-scopes.json'


def comparisons(values, questions):
    out = []
    for before, after in PAIRS:
        modes = {}
        for mode in MODES:
            a, b = values[before][mode], values[after][mode]
            modes[mode] = dict(delta=LIB['macro'](b-a, questions)[0].tolist(),
                ci95=LIB['interval'](b-a, questions),
                gainedFirst=int(((b[:, 0] == 1) & (a[:, 0] == 0)).sum()),
                lostFirst=int(((a[:, 0] == 1) & (b[:, 0] == 0)).sum()),
                gainedFive=int(((b[:, 1] == 1) & (a[:, 1] == 0)).sum()),
                lostFive=int(((a[:, 1] == 1) & (b[:, 1] == 0)).sum()))
        out.append(dict(before=before, after=after, modes=modes))
    return out


def summary(values, questions, include_comparisons=True):
    out = dict(questions=len(questions), questionSources=len({q[1] for q in questions}),
               rates=LIB['summarize'](values, questions))
    if include_comparisons:
        out['comparisons'] = comparisons(values, questions)
    return out


def geometry(groups):
    out = {}
    for name in CONFIGS:
        docs = [g for group in groups for g in group[name]]
        cores = [c for g in docs for c in g['cores']]
        tokens = np.asarray([c['tokens'] for c in cores])
        out[name] = dict(sources=len(docs), chunks=len(cores),
            chunksByLayout=dict(collections.Counter(c['layout'] for c in cores)),
            coreTokensMean=float(tokens.mean()), coreTokensMedian=float(np.median(tokens)),
            coresBelow64=int((tokens < 64).sum()),
            indexEmbeddings=sum(g['indexEmbeddings'] for g in docs),
            indexEmbeddingTokens=sum(g['indexEmbeddingTokens'] for g in docs),
            embeddingInputs=sum(g['embeddingInputs'] for g in docs),
            embeddingTokens=sum(g['embeddingTokens'] for g in docs))
    return out


def load(fold, stamps):
    docs = LIB['sources'](fold)
    values, questions, geometries, raw, expected = {}, {}, {}, {}, None
    protocol_hash = hashlib.sha256(json.dumps(PROTOCOL, separators=(',', ':')).encode()).hexdigest()
    for config in PROTOCOL['configurations']:
        name, arm = config['name'], config['arm']
        data = LIB['zipped'](ROOT / fold / (name+'.json.gz'))
        assert data['config'] == config
        stamp = data['stamp']
        assert not stamp['smoke']
        assert stamp['protocolHash'] == protocol_hash
        assert stamp['model'] == PROTOCOL['model'] and stamp['dimension'] == PROTOCOL['dimensions']
        runtime = json.loads((ROOT / arm / 'runtime.json').read_bytes())
        assert runtime['implementationHash'] == stamp['implementationHash']
        stamps.setdefault(arm, stamp)
        assert stamps[arm] == stamp
        geom = data['geometry']
        assert len(geom) == len(docs)
        assert len({g['source'] for g in geom}) == len(docs)
        for g in geom:
            assert g['sourceHash'] == docs[g['source']]['hash']
        identities = [(g['source'], g['domain'], g['format'], g['rawHash'], g['sourceHash']) for g in geom]
        expected = expected or identities
        assert expected == identities, 'Arms must use identical complete sources'
        geometries[name] = geom
        raw[name] = data['runs']
        for run in data['runs']:
            scope = run['scope']
            ids = [LIB['identity'](q) for q in run['questions']]
            assert len(ids) == len(set(ids))
            questions.setdefault(scope, ids)
            assert questions[scope] == ids
            # Check labels, query text and accepted alternatives, not only IDs.
            labels = [{k: v for k, v in q.items() if k != 'hits'} for q in run['questions']]
            if name != CONFIGS[0]:
                baseline = next(r for r in raw[CONFIGS[0]] if r['scope'] == scope)
                assert labels == [{k: v for k, v in q.items() if k != 'hits'} for q in baseline['questions']]
            values.setdefault(scope, {})[name] = LIB['grade'](run, docs)
    # With no native headings or HTML containers, the new scopes cannot change cores.
    controls = 0
    for profile in PROFILES:
        for before, after in zip(geometries[profile+'-before'], geometries[profile+'-scoped']):
            if before['format'] != 'html' and before['nativeHeadings'] == 0:
                assert before['cores'] == after['cores'], (fold, profile, before['source'])
                controls += 1
    return questions, values, geometries, raw, controls


def examples_for(fold, questions, values, raw):
    examples = []
    for profile in PROFILES:
        a, b = [raw[profile+'-'+arm][0] for arm in ('before', 'scoped')]
        assert a['scope'] == b['scope'] == fold
        for mode in MODES:
            av, bv = [values[profile+'-'+arm][mode] for arm in ('before', 'scoped')]
            for metric in (0, 1):
                for gain in (True, False):
                    ids = np.flatnonzero((bv[:, metric] > av[:, metric]) if gain else (bv[:, metric] < av[:, metric]))
                    # First cases in frozen source order; never choose only attractive examples.
                    for i in ids[:2]:
                        def shown(run):
                            return [{k: run['views'][j][k] for k in ('source', 'text', 'ranges', 'tokens')}
                                    for j in run['questions'][i]['hits'][mode]]
                        q = a['questions'][i]
                        examples.append(dict(fold=fold, profile=profile, mode=mode, metric=FIELDS[metric],
                            gain=gain, id=questions[i], question=q['text'], references=q.get('references', [q.get('ranges')]),
                            before=shown(a), after=shown(b)))
    return examples


def report():
    result = dict(protocol=PROTOCOL, fields=FIELDS, scopes={}, runtimes={})
    qs_all, combined, groups, all_examples = [], collections.defaultdict(lambda: collections.defaultdict(list)), [], []
    controls = 0
    published_examples = []
    for fold in PROTOCOL['folds']:
        questions, values, geom, raw, count = load(fold, result['runtimes'])
        groups.append(geom)
        controls += count
        for scope, qs in questions.items():
            result['scopes'][scope] = summary(values[scope], qs)
            result['scopes'][scope]['sources'] = len(geom[CONFIGS[0]])
            if scope == fold and fold != 'development':
                qs_all.extend(qs)
                for name, modes in values[scope].items():
                    for mode, rows in modes.items():
                        combined[name][mode].append(rows)
        if fold != 'development':
            all_examples.extend(examples_for(fold, questions[fold], values[fold], raw))
        if fold == 'confirmation':
            # Two inspected Markdown cases used in the narrative report. Keep all
            # arms and exact source ranges, so the examples are independently checkable.
            for source, question_id, mode in [('pandoc', 'pandoc-37', 'default'), ('poetry', 'poetry-13', 'dense')]:
                example = dict(source=source, id=question_id, mode=mode, profile='blocks512', arms={})
                for arm in PROTOCOL['arms']:
                    name = 'blocks512-'+arm
                    run = raw[name][0]
                    i = next(i for i, q in enumerate(run['questions']) if q['source'] == source and q['id'] == question_id)
                    q = run['questions'][i]
                    example.update(question=q['text'], references=q.get('references', [q.get('ranges')]))
                    example['arms'][arm] = dict(scores=values[fold][name][mode][i].tolist(), hits=[
                        {k: run['views'][j][k] for k in ('source', 'ranges', 'tokens')} for j in q['hits'][mode]])
                published_examples.append(example)
        print('Graded', fold, len(questions[fold]), 'questions', flush=True)
    assert len(qs_all) == len(set(qs_all))
    combined = {name: {mode: np.vstack(rows) for mode, rows in modes.items()} for name, modes in combined.items()}
    result['validation'] = summary(combined, qs_all)
    result['validation']['sources'] = sum(len(g[CONFIGS[0]]) for g in groups[1:])
    result['geometry'] = geometry(groups)
    by_source = {g['source']: g for group in groups[1:] for g in group['blocks256-ownership']}
    result['validationSubsets'] = {}
    predicates = {
        'nativeHeadings': lambda g: g['nativeHeadings'] > 0,
        'noNativeHeadings': lambda g: g['nativeHeadings'] == 0,
        'html': lambda g: g['format'] == 'html',
        'markdown': lambda g: g['format'] == 'markdown',
        'text': lambda g: g['format'] == 'text'
    }
    for name, predicate in predicates.items():
        ix = [i for i, q in enumerate(qs_all) if predicate(by_source[q[1]])]
        subset = {k: {m: r[ix] for m, r in modes.items()} for k, modes in combined.items()}
        result['validationSubsets'][name] = summary(subset, [qs_all[i] for i in ix])
    changes = []
    for before, after in PAIRS:
        changed = [a for group in groups for a, b in zip(group[before], group[after]) if a['cores'] != b['cores']]
        changes.append(dict(before=before, after=after, sources=len(changed),
            formats=dict(collections.Counter(g['format'] for g in changed)),
            nativeHeadings=sum(g['nativeHeadings'] > 0 for g in changed)))
    result['coreChanges'] = changes
    usage = []
    for file in sorted((ROOT / 'executions').glob('*.json')):
        run = json.loads(file.read_bytes())
        assert run['stamp']['protocolHash'] == next(iter(result['runtimes'].values()))['protocolHash']
        usage.append(dict(file=file.name, completed=run['completed'], args=run['args'],
            apiRequests=sum(s['apiRequests'] for s in run['replayStats']),
            apiInputTokens=sum(s['apiInputTokens'] for s in run['replayStats'])))
    result['usage'] = usage
    result['integrity'] = dict(comparedQuestions=sum(result['scopes'][f]['questions'] for f in PROTOCOL['folds']),
        publicSearches=sum(s['questions'] for s in result['scopes'].values())*len(CONFIGS)*len(MODES),
        headlessNonHtmlGeometryControls=controls,
        equalSources=True, equalQuestionsAndLabels=True,
        apiRequests=sum(u['apiRequests'] for u in usage), apiInputTokens=sum(u['apiInputTokens'] for u in usage))
    RESULT.write_text(json.dumps(result, indent=2)+'\n', encoding='utf8')
    (ROOT / 'examples.json').write_text(json.dumps(all_examples, indent=2)+'\n', encoding='utf8')
    (HERE / 'results/2026-11-30-headed-scopes-examples.json').write_text(
        json.dumps(published_examples, indent=2)+'\n', encoding='utf8')
    for name, modes in result['validation']['rates'].items():
        print(name, {m: np.round(np.asarray(v['macro'])*[100,100,100,1,1], 2).tolist() for m, v in modes.items()})
    print('Wrote', RESULT)


if __name__ == '__main__':
    report()
