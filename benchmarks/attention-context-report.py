"""Grade the zero-cost controls and report the frozen selector preflight."""
import collections
import gzip
import hashlib
import json
import runpy
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
BASE = runpy.run_path(str(HERE / 'structural-merge-budget.py'))
EV = BASE['EV']


def load(path):
    return json.loads(path.read_bytes())


def evidence_location(question, run, mode, docs, limit):
    """Locate complete evidence in the actual winning displayed spans and core spans."""
    refs = [(question['source'], r) for r in question.get('references', [question.get('ranges')])]
    refs.extend((a['source'], a['ranges']) for a in question.get('alternativeSources', []))
    views = [run['views'][i] for i in question['hits'][mode][:limit]]
    cores = question['hitCores'][mode][:limit]
    locations = set()
    for source, ranges in refs:
        o = docs[source]['o']
        ref = EV.union((o[a], o[b]) for a, b in ranges)
        shown = EV.union((o[a], o[b]) for v in views if v['source'] == source for a, b in v['ranges'])
        core = EV.union((o[a], o[b]) for c in cores if c['source'] == source for a, b in c['ranges'])
        size = EV.size(ref)
        if EV.size(EV.intersect(shown, ref)) != size:
            continue
        inside = EV.size(EV.intersect(core, ref))
        locations.add('core' if inside == size else 'display-context' if inside == 0 else 'both')
    return next(iter(locations)) if len(locations) == 1 else 'multiple-valid-locations' if locations else 'unresolved'


def main():
    assert len(sys.argv) == 2, 'Usage: python benchmarks/attention-context-report.py <run-directory>'
    directory = Path(sys.argv[1]).resolve()
    assert directory.parent == (HERE / '.cache/attention-context').resolve()
    manifest = load(directory / 'manifest.json')
    census = load(directory / 'census-development.json')
    fixtures = load(directory / 'fixture-results.json')
    contract = load(directory / 'model-contract.json')
    baseline = json.loads(gzip.decompress((directory / 'baseline-development.json.gz').read_bytes()))
    assert baseline['stamp'] == manifest['stamp'] and baseline['parity']
    run = baseline['run']
    docs = BASE['sources']('development')
    values = BASE['grade'](run, docs)
    identities = [BASE['identity'](q) for q in run['questions']]
    metrics, deltas, changes = {}, {}, {}
    for mode, rows in values.items():
        mean, domains = BASE['macro'](rows, identities)
        metrics[mode] = {'complete1': mean[0], 'complete5': mean[1], 'firstF1': mean[2],
                        'firstTokens': mean[3], 'topFiveTokens': mean[4],
                        'domains': {d: {'complete1': v[0], 'complete5': v[1]} for d, v in domains.items()}}
    for scoring in ('dense', 'default'):
        keep, drop = values['keep/'+scoring], values['drop/'+scoring]
        delta = drop-keep
        deltas[scoring] = {'dropMinusKeep': BASE['macro'](delta, identities)[0][:2].tolist(),
                          'paired95CI': BASE['interval'](delta[:, :2], identities)}
        for metric, column, limit in [('complete1', 0, 1), ('complete5', 1, 5)]:
            for winner, loser in [('keep', 'drop'), ('drop', 'keep')]:
                a, b = values[winner+'/'+scoring], values[loser+'/'+scoring]
                changed = [i for i in range(len(identities)) if a[i, column] > b[i, column]]
                counts = collections.Counter(evidence_location(run['questions'][i], run, winner+'/'+scoring, docs, limit)
                                             for i in changed)
                assert not counts['unresolved']
                changes[scoring+'/'+metric+'/'+winner+'Wins'] = {
                    'queries': len(changed), 'evidenceLocation': dict(counts),
                    'identities': [identities[i] for i in changed]}
    core_lengths = [n for source in census['details'] for n in source['coreWordPieces']]
    types = collections.Counter()
    for source in census['details']:
        types.update(source['unitTypes'])
    attention_mass = {}
    padding_maxima = collections.Counter()
    for band in ('<=128', '129-256'):
        rows = [r for r in fixtures['rows'] if r['band'] == band]
        for variant in ('relevant', 'distractor'):
            attention_mass[band+'/'+variant] = np.mean(
                [r[variant+'Diagnostics']['excludedMass'] for r in rows], axis=0).tolist()
            for r in rows:
                strongest = r[variant+'Diagnostics']['strongest']
                if any(strongest[k].startswith('padding') for k in ('left', 'right')):
                    padding_maxima[variant] += 1
    summary = {
        'decision': 'STOP_RELATION_GATE' if fixtures['selectedLayers'] is None else 'RELATION_GATE_PASSED',
        'planCommit': manifest['protocol']['planCommit'], 'stamp': manifest['stamp'],
        'artifactDirectory': str(directory.relative_to(HERE)).replace('\\', '/'),
        'analysisScriptSHA256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'gradingCodeSHA256': {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                              for p in [HERE/'structural-merge-budget.py', HERE/'paragraph-ranking.py',
                                        HERE/'bounded-passages.py', Path(EV.__file__)]},
        'pythonVersion': sys.version, 'numpyVersion': np.__version__,
        'newEmbeddingTokens': 0, 'developmentQueries': len(identities),
        'census': {k: v for k, v in census.items() if k != 'details'},
        'unitTypes': dict(types),
        'coreWordPiecesIncludingSpecials': dict(zip(['median', 'p90', 'p95', 'maximum'],
                                                   np.quantile(core_lengths, [.5, .9, .95, 1]).tolist())),
        'modelContract': contract, 'fixtures': fixtures,
        'excludedAttentionMassByLayer': attention_mass, 'fixturePaddingMaxima': dict(padding_maxima),
        'controls': metrics, 'controlDeltas': deltas, 'controlEvidence': changes,
        'limits': ['Synthetic relation checks are not retrieval results.',
                   'Only development source/question outcomes were evaluated.',
                   'No attention/cosine/random retrieval comparison or validation was run after the failed gate.',
                   'Two length bands share twelve base cases; the 24 fixtures are not independent samples.',
                   'Evidence location is descriptive and does not establish the causal reason a key won.']
    }
    result = HERE / 'results/2026-12-01-attention-context.json'
    result.write_text(json.dumps(summary, indent=2, ensure_ascii=False)+'\n', encoding='utf8')
    (directory / 'summary.json').write_text(json.dumps(summary, indent=2, ensure_ascii=False)+'\n', encoding='utf8')
    print(json.dumps({k: summary[k] for k in ['decision', 'developmentQueries', 'coreWordPiecesIncludingSpecials',
                                            'controls', 'controlDeltas', 'fixturePaddingMaxima']}, indent=2))
    print('Evidence:', json.dumps({k: {a: b for a, b in v.items() if a != 'identities'}
                                   for k, v in changes.items()}, indent=2))
    print('Wrote', result)


if __name__ == '__main__':
    main()
