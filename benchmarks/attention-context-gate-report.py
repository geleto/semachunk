"""Freeze real-gate nominees on development, then grade unchanged validation arms."""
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
PRIOR = runpy.run_path(str(HERE/'attention-context-report.py'))


def read(path):
    return json.loads(path.read_bytes())


def zipped(path):
    return json.loads(gzip.decompress(path.read_bytes()))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def freeze(path, value):
    if path.exists():
        assert read(path) == value, 'Frozen selection changed'
    else:
        path.write_text(json.dumps(value, indent=2, ensure_ascii=False)+'\n', encoding='utf8')


def graded(run):
    fold = run['scope'].removeprefix('shared-')
    values = BASE['grade'](run, BASE['sources'](fold))
    ids = [BASE['identity'](q) for q in run['questions']]
    return values, ids


def metrics(values, ids):
    out = {}
    for name, rows in values.items():
        mean, domains = BASE['macro'](rows, ids)
        out[name] = {'macro': mean.tolist(), 'domains': {d: v.tolist() for d, v in domains.items()}}
    return out


def choose(names, rates, recipes, protocol):
    tolerance = protocol['selection']['nearTie']
    best = max(rates[n+'/dense']['macro'][1] for n in names)
    candidates = [n for n in names if rates[n+'/dense']['macro'][1] >= best-tolerance]
    best = max(rates[n+'/dense']['macro'][0] for n in candidates)
    candidates = [n for n in candidates if rates[n+'/dense']['macro'][0] >= best-tolerance]
    policy_order = {p['name']: i for i, p in enumerate(protocol['singleSurvivor'])}

    def preference(name):
        recipe = recipes.get(name, {})
        cost = 0 if name in ('keep', 'drop') else 1 if recipe['field'] == 'cosine' else 2
        target = recipe.get('target', 0 if name == 'keep' else 1)
        policy = policy_order.get(recipe.get('policy', {}).get('name'), 0)
        return cost, target, policy, name

    return min(candidates, key=preference)


def select(directory):
    manifest = read(directory/'manifest.json')
    raw = zipped(directory/'candidates-development.json.gz')
    assert raw['stamp'] == manifest['stamp'] and raw['parity']
    values, ids = graded(raw['runs'][0])
    rates = metrics(values, ids)
    recipes = {n: {k: arm[k] for k in ('field', 'target', 'policy')} for n, arm in raw['arms'].items()}
    attention = choose([n for n in recipes if n.startswith('attention-')], rates, recipes, manifest['protocol'])
    cosine = choose([n for n in recipes if n.startswith('cosine-')], rates, recipes, manifest['protocol'])
    comparator = choose(['keep', 'drop', cosine], rates, recipes, manifest['protocol'])
    result = {'stamp': manifest['stamp'], 'attention': attention, 'cosine': cosine,
              'strongestCheap': comparator, 'recipes': recipes,
              'developmentArtifactSHA256': sha(directory/'candidates-development.json.gz'),
              'calibrationSHA256': sha(directory/'calibration.json'),
              'selectionCodeSHA256': sha(Path(__file__)), 'development': rates,
              'note': 'Frozen before random and non-development outcomes. Failed relation fixtures overridden by user.'}
    selection_file = directory/'selection.json'
    if selection_file.exists():
        # Report-only edits can change this file's hash. Verify every frozen
        # decision/data field while preserving the original selection provenance.
        previous = read(selection_file)
        assert {k: v for k, v in previous.items() if k != 'selectionCodeSHA256'} == \
               {k: v for k, v in result.items() if k != 'selectionCodeSHA256'}, 'Frozen selection changed'
    else:
        freeze(selection_file, result)
    print('Frozen nominees:', attention, cosine, '; strongest simpler:', comparator)
    for name, rate in rates.items():
        if name.endswith('/dense'):
            print(name, np.round(np.array(rate['macro'][:3])*100, 3).tolist())


def comparison(a, b, ids):
    delta = b-a
    mean, domains = BASE['macro'](delta, ids)
    return {'delta': mean.tolist(), 'paired95CI': BASE['interval'](delta[:, :3], ids),
            'domains': {d: v.tolist() for d, v in domains.items()},
            'gainedFirst': int(np.sum(b[:, 0] > a[:, 0])), 'lostFirst': int(np.sum(b[:, 0] < a[:, 0])),
            'gainedFive': int(np.sum(b[:, 1] > a[:, 1])), 'lostFive': int(np.sum(b[:, 1] < a[:, 1]))}


def summary(values, ids, selection):
    values = dict(values)
    random_variability = {}
    comparisons = {}
    for mode in ('dense', 'default'):
        random_names = sorted(n for n in values if n.startswith('random') and n.endswith('/'+mode))
        if random_names:
            matrix = np.stack([values[n] for n in random_names])
            values['random-mean/'+mode] = matrix.mean(axis=0)
            rates = np.array([BASE['macro'](v, ids)[0] for v in matrix])
            random_variability[mode] = {'seeds': len(random_names), 'minimum': rates.min(axis=0).tolist(),
                                        'maximum': rates.max(axis=0).tolist(), 'std': rates.std(axis=0).tolist()}
        candidate = selection['attention']+'/'+mode
        if candidate not in values:
            continue
        for name in dict.fromkeys(['keep', 'drop', selection['cosine'], selection['strongestCheap'],
                                   'cosine-rate-matched', 'random-mean']):
            if name+'/'+mode in values:
                comparisons[name+'/'+mode] = comparison(values[name+'/'+mode], values[candidate], ids)
    return {'questions': len(ids), 'rates': metrics(values, ids), 'comparisons': comparisons,
            'randomSeedVariability': random_variability}


def changed_evidence(raw, selection, boundary_rows):
    run = raw['runs'][0]
    values, ids = graded(run)
    docs = BASE['sources'](raw['fold'])
    by_source = collections.defaultdict(list)
    for b in boundary_rows:
        by_source[b['source']].append(b)
    results = {}
    for mode in ('dense', 'default'):
        name = selection['attention']+'/'+mode
        before, after = values['keep/'+mode], values[name]
        for metric, col, limit in [('complete1', 0, 1), ('complete5', 1, 5)]:
            for direction, sign in [('gained', 1), ('lost', -1)]:
                indices = np.flatnonzero(sign*(after[:, col]-before[:, col]) > 0)
                winner = name if sign == 1 else 'keep/'+mode
                cases = []
                for i in indices:
                    q = run['questions'][i]
                    # Find neighbours whose contribution to an actual winning/losing
                    # first-five core was dropped. Use the opposite endpoint's spans.
                    neighbours = collections.defaultdict(list)
                    for key in ['keep/'+mode, name]:
                        for core in q['hitCores'][key][:limit]:
                            for boundary in by_source[core['source']]:
                                if boundary['decisions'][selection['attention']]:
                                    continue
                                side = 0 if core['chunkIndex'] == boundary['left'] else 1 if core['chunkIndex'] == boundary['right'] else None
                                if side is not None and boundary['weights'][side] > 0:
                                    neighbours[core['source']].extend(boundary['coreRanges'][1-side])
                    refs = [(q['source'], r) for r in q.get('references', [q.get('ranges')])]
                    refs.extend((a['source'], a['ranges']) for a in q.get('alternativeSources', []))
                    intersected = False
                    for source, ranges in refs:
                        o = docs[source]['o']
                        ref = BASE['EV'].union((o[a], o[b]) for a, b in ranges)
                        removed = BASE['EV'].union((o[a], o[b]) for a, b in neighbours[source])
                        intersected |= BASE['EV'].size(BASE['EV'].intersect(ref, removed)) > 0
                    cases.append({'identity': ids[i], 'question': q['text'],
                                  'winningEvidenceLocation': PRIOR['evidence_location'](q, run, winner, docs, limit),
                                  'evidenceIntersectsDroppedNeighbourOfChangedHits': intersected})
                results[mode+'/'+metric+'/'+direction] = cases
    return results


def report(directory):
    manifest = read(directory/'manifest.json')
    selection = read(directory/'selection.json')
    assert selection['stamp'] == manifest['stamp']
    assert selection['developmentArtifactSHA256'] == sha(directory/'candidates-development.json.gz')
    assert selection['calibrationSHA256'] == sha(directory/'calibration.json')
    candidates = zipped(directory/'candidates-development.json.gz')
    result = {'protocol': manifest['protocol'], 'stamp': manifest['stamp'], 'selection': selection,
              'fields': ['complete1', 'complete5', 'firstF1', 'firstTokens', 'topFiveTokens'],
              'scopes': {}, 'artifacts': {}, 'geometry': {}, 'evidence': {},
              'analysisSHA256': sha(Path(__file__)), 'artifactDirectory': str(directory.relative_to(HERE)).replace('\\', '/'),
              'developmentSweep': {k: candidates[k] for k in ('sources', 'semanticCores', 'inference', 'projection', 'seconds', 'arms')}}
    combined = collections.defaultdict(list)
    combined_semantic = collections.defaultdict(list)
    combined_ids = []
    semantic_ids = []
    for fold in manifest['protocol']['folds']:
        path = directory/('final-'+fold+'.json.gz')
        raw = zipped(path)
        assert raw['stamp'] == manifest['stamp'] and raw['parity'] and raw['newEmbeddingTokens'] == 0
        boundary_file = directory/('boundaries-final-'+fold+'.json')
        data_file = directory/('data-'+fold+'.json')
        data = read(data_file)
        docs = BASE['sources'](fold)
        assert len(data['sources']) == len(docs) == raw['sources']
        for source in data['sources']:
            assert source['sourceHash'] == docs[source['source']]['hash'], 'Grading source changed'
        result['artifacts'][fold] = {'retrievalSHA256': sha(path), 'dataSHA256': sha(data_file),
                                     'boundariesSHA256': sha(boundary_file)}
        boundary_rows = read(boundary_file)
        reasons = collections.Counter(b['capacityReason'] or 'scorable' for b in boundary_rows)
        result['geometry'][fold] = {k: raw[k] for k in ('sources', 'semanticCores', 'inference', 'projection', 'cacheHits', 'seconds')}
        result['geometry'][fold].update(arms=raw['arms'], capacityReasons=dict(reasons))
        scorable = [b for b in boundary_rows if b['scorable']]
        bins = {}
        for label, low, high in [('upTo128', 0, 128), ('129to192', 129, 192), ('193to256', 193, 256)]:
            rows = [b for b in scorable if low <= b['tokens'] <= high]
            if rows:
                bins[label] = {'boundaries': len(rows),
                               'meanScore': float(np.mean([b['attention'] for b in rows])),
                               'dropRate': float(np.mean([not b['decisions'][selection['attention']] for b in rows])),
                               'meanRenderedUnitPairs': float(np.mean([b['units'][0]*b['units'][1] for b in rows])),
                               'excludedAttentionMassByLayer': np.mean(
                                   [b['diagnostics']['excludedMass'] for b in rows], axis=0).tolist()}
        result['geometry'][fold]['lengthDiagnostics'] = bins
        endpoints = collections.defaultdict(list)
        for boundary in boundary_rows:
            for side, index in enumerate([boundary['left'], boundary['right']]):
                if boundary['weights'][side] > 0:
                    endpoints[(boundary['source'], index)].append(boundary)
        for name, arm in result['geometry'][fold]['arms'].items():
            arm['newSingleSurvivors'] = sum(len(edges) == 2 and
                sum(edge['decisions'][name] for edge in edges) == 1 for edges in endpoints.values())
        for run in raw['runs']:
            values, ids = graded(run)
            key = run['scope']+('-semantic' if run['semanticOnly'] else '')
            result['scopes'][key] = summary(values, ids, selection)
            if run['scope'] == fold and not run['semanticOnly'] and fold != 'development':
                combined_ids.extend(ids)
                for name, rows in values.items():
                    combined[name].append(rows)
            if run['scope'] == fold and run['semanticOnly'] and fold != 'development':
                semantic_ids.extend(ids)
                for name, rows in values.items():
                    combined_semantic[name].append(rows)
        result['evidence'][fold] = changed_evidence(raw, selection, boundary_rows)
    assert len(combined_ids) == len(set(combined_ids))
    result['validation'] = summary({n: np.vstack(rows) for n, rows in combined.items()}, combined_ids, selection)
    assert semantic_ids == combined_ids
    result['validationSemantic'] = summary({n: np.vstack(rows) for n, rows in combined_semantic.items()}, semantic_ids, selection)
    executions = [result['developmentSweep'], *result['geometry'].values()]
    result['executionCost'] = {'modelCalls': sum(x['inference']['calls'] for x in executions),
                               'modelSeconds': sum(x['inference']['modelMs'] for x in executions)/1000,
                               'runSeconds': sum(x['seconds'] for x in executions),
                               'peakInferenceRss': max(x['inference']['peakRss'] for x in executions),
                               'newEmbeddingTokens': 0}
    p = manifest['protocol']['selection']

    def practical(scope):
        comparisons = scope['comparisons']
        return all(comparisons[n+'/dense']['delta'][1] >= p['minimumGain'] and
                   comparisons[n+'/dense']['delta'][0] >= -p['maximumComplete1Loss']
                   for n in dict.fromkeys(['keep', selection['strongestCheap']]))

    dev = result['scopes']['development']
    validation = result['validation']
    ci_positive = all(validation['comparisons'][n+'/dense']['paired95CI'][1][0] > 0
                      for n in dict.fromkeys(['keep', selection['strongestCheap'], 'random-mean']))
    random_benefit = dev['comparisons']['random-mean/dense']['delta'][1] > 0 and \
        validation['comparisons']['random-mean/dense']['delta'][1] > 0
    success = practical(dev) and practical(validation) and ci_positive and random_benefit
    result['decision'] = {'success': success, 'developmentPractical': practical(dev),
                          'validationPractical': practical(validation), 'validationPositiveIntervals': ci_positive,
                          'beatsRandomMean': random_benefit, 'newEmbeddingTokens': 0,
                          'validationLabel': 'Reused non-development folds; no independent-confirmation claim',
                          'next': 'Commit and proceed to A' if success else 'Do not promote the tested gate; report weighting and uncertainty'}
    destination = HERE/'results/2026-12-01-attention-neighbour-gate.json'
    destination.write_text(json.dumps(result, indent=2, ensure_ascii=False)+'\n', encoding='utf8')
    (directory/'gate-summary.json').write_text(json.dumps(result, indent=2, ensure_ascii=False)+'\n', encoding='utf8')
    for label, scope in [('development', dev), ('validation', validation)]:
        print(label, scope['questions'], 'questions')
        for name in ['keep', 'drop', selection['attention'], selection['cosine'], 'cosine-rate-matched', 'random-mean']:
            print(name, {m: np.round(np.array(scope['rates'][name+'/'+m]['macro'][:3])*100, 3).tolist()
                         for m in ('dense', 'default')})
        print('Attention minus keep:', json.dumps(scope['comparisons']['keep/dense']))
    print('Decision:', json.dumps(result['decision']))
    print('Wrote', destination)


if __name__ == '__main__':
    assert len(sys.argv) == 3 and sys.argv[1] in ('select', 'report')
    directory = Path(sys.argv[2]).resolve()
    assert directory.parent == (HERE/'.cache/attention-context').resolve()
    {'select': select, 'report': report}[sys.argv[1]](directory)
