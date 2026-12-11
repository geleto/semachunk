"""Select global weights on development, then report frozen follow-up comparisons."""
import gzip
import hashlib
import json
import runpy
import sys
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
BASE = runpy.run_path(str(HERE/'structural-merge-budget.py'))

def read(path):
    return json.loads(path.read_bytes())

def zipped(path):
    return json.loads(gzip.decompress(path.read_bytes()))

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def grade(run):
    return BASE['grade'](run, BASE['sources'](run['scope'])), [BASE['identity'](q) for q in run['questions']]

def metrics(values, ids):
    return {n: {'macro': BASE['macro'](v, ids)[0].tolist(),
                'domains': {d: r.tolist() for d, r in BASE['macro'](v, ids)[1].items()}}
            for n, v in values.items()}

def family(recipe):
    return recipe['method']+'-'+recipe['selector'].split('-')[0]

def choose(names, rates, recipes, protocol, mode='dense'):
    tol = protocol['selection']['nearTie']
    best = max(rates[n+'/'+mode]['macro'][1] for n in names)
    names = [n for n in names if rates[n+'/'+mode]['macro'][1] >= best-tol]
    best = max(rates[n+'/'+mode]['macro'][0] for n in names)
    names = [n for n in names if rates[n+'/'+mode]['macro'][0] >= best-tol]
    def preference(n):
        r = recipes[n]
        selector = r['selector']
        kind = selector.split('-')[0]
        target = int(selector.split('-d')[1]) if '-d' in selector else 0
        # Core needs no context, even though its recipe says vector/all.
        return (0 if n == 'core' else {'all': 0, 'cosine': 1, 'attention': 2}[kind],
                0 if n == 'core' else {'vector': 0, 'joint': 1, 'reader': 2}[r['method']],
                target, r['policy'] == 'remove', abs(r['alpha']-.7), n)
    return min(names, key=preference)

def select(directory):
    manifest = read(directory/'manifest.json')
    raw = zipped(directory/'candidates-development.json.gz')
    assert raw['stamp'] == manifest['stamp'] and raw['parity']
    values, ids = grade(raw['runs'][0])
    rates, recipes, protocol = metrics(values, ids), raw['recipes'], manifest['protocol']
    nominees = {}
    for f in protocol['selection']['families']:
        names = [n for n, r in recipes.items() if n != 'core' and family(r) == f]
        nominees[f] = {m: choose(names, rates, recipes, protocol, m) for m in ('dense', 'default')}
    finalists = ['keep', 'core']
    for v in nominees.values():
        finalists.extend(v.values())
    # Extended-only uses the dense family's frozen selector, no second threshold search.
    pure = {}
    for f in ['joint-all', 'joint-attention', 'joint-cosine', 'reader-all']:
        r = recipes[nominees[f]['dense']]
        name = next(n for n, s in recipes.items() if s['method'] == r['method'] and
                    s['selector'] == r['selector'] and s['alpha'] == 0)
        pure[f] = name
        finalists.append(name)
    finalists = list(dict.fromkeys(finalists))
    simpler = {m: choose([n for n in finalists if 'attention' not in recipes[n]['selector']],
                         rates, recipes, protocol, m) for m in ('dense', 'default')}
    best = {m: choose(finalists, rates, recipes, protocol, m) for m in ('dense', 'default')}
    result = {'stamp': manifest['stamp'], 'recipes': recipes, 'nominees': nominees,
              'pure': pure, 'finalists': finalists, 'strongestSimpler': simpler, 'best': best,
              'development': rates, 'developmentSHA256': sha(directory/'candidates-development.json.gz'),
              'selectionCodeSHA256': sha(Path(__file__)),
              'note': 'Frozen before inspecting this experiment on non-development folds.'}
    target = directory/'selection.json'
    if target.exists():
        previous = read(target)
        assert {k: v for k, v in previous.items() if k != 'selectionCodeSHA256'} == \
               {k: v for k, v in result.items() if k != 'selectionCodeSHA256'}
    else:
        target.write_text(json.dumps(result, indent=2)+'\n', encoding='utf8')
    print('Nominees:', json.dumps(nominees))
    print('Best:', best, '; simpler:', simpler, '; finalists:', len(finalists))
    for n in finalists:
        print(n, 'dense', np.round(np.array(rates[n+'/dense']['macro'][:2])*100, 3).tolist(),
              'default', np.round(np.array(rates[n+'/default']['macro'][:2])*100, 3).tolist())

def compare(a, b, ids):
    delta = b-a
    mean, domains = BASE['macro'](delta, ids)
    return {'delta': mean.tolist(), 'paired95CI': BASE['interval'](delta[:, :3], ids),
            'domains': {d: v.tolist() for d, v in domains.items()},
            'gainedFive': int(np.sum(b[:, 1] > a[:, 1])), 'lostFive': int(np.sum(b[:, 1] < a[:, 1]))}

def report(directory):
    manifest, selection = read(directory/'manifest.json'), read(directory/'selection.json')
    folds, inputs, accumulated, all_ids, reference_values = {}, {}, {}, [], {}
    resources = {'newTokens': 0, 'newInputs': 0, 'apiRequests': 0, 'evaluationSeconds': 0, 'maximumRss': 0}
    audit = read(directory/'drift-audit.json')
    for k, s in [('newTokens','apiInputTokens'),('newInputs','apiInputs'),('apiRequests','apiRequests')]:
        resources[k] += audit['stats'][s]
    # Initial embedding generation preceded a numerical no-op/tie-preservation
    # fix. Its vectors are reused, and its paid requests must still be counted.
    preparation = directory.parent/'9e3e5c848eadbce4e8c4'/'embeddings-candidates-development.json'
    if preparation.exists() and preparation.parent != directory:
        prior = read(preparation)
        resources['preparationEmbeddingArtifact'] = str(preparation.relative_to(HERE))
        resources['preparationEmbeddingSHA256'] = sha(preparation)
        for k, s in [('newTokens','apiInputTokens'),('newInputs','apiInputs'),('apiRequests','apiRequests')]:
            resources[k] += prior['stats'][s]
    development = zipped(directory/'candidates-development.json.gz')
    for raw in [development] + [zipped(directory/('final-'+f+'.json.gz')) for f in manifest['protocol']['folds'][1:]]:
        assert raw['stamp'] == manifest['stamp'] and raw['parity']
        if raw['phase'] == 'final':
            assert raw['selectionSHA256'] == sha(directory/'selection.json')
        for k, s in [('newTokens','apiInputTokens'),('newInputs','apiInputs'),('apiRequests','apiRequests')]:
            resources[k] += raw['embeddings']['stats'][s]
        resources['evaluationSeconds'] += raw['seconds']
        resources['maximumRss'] = max(resources['maximumRss'], raw['peakRss'])
        name = raw['phase']+'-'+raw['fold']+'.json.gz'
        inputs[name] = sha(directory/name)
        if raw['phase'] == 'candidates':
            continue
        values, ids = grade(raw['runs'][0])
        folds[raw['fold']] = {'questions': len(ids), 'sources': raw['sources'], 'rates': metrics(values, ids)}
        all_ids.extend(ids)
        for n, v in values.items():
            accumulated.setdefault(n, []).append(v)
        refpath = directory/('references-'+raw['fold']+'.json.gz')
        ref = zipped(refpath)
        assert ref['stamp'] == manifest['stamp'] and ref['parity']
        assert ref['manifest']['codeSHA256'] == sha(HERE/'context-fusion-curves.mjs')
        assert ref['manifest']['selectionSHA256'] == sha(directory/'selection.json')
        assert ref['embeddings']['stats']['apiRequests'] == 0
        rv, ri = grade(ref['runs'][0])
        assert ri == ids
        assert ref['runs'][0]['views'] == raw['runs'][0]['views']
        for rq, oq in zip(ref['runs'][0]['questions'], raw['runs'][0]['questions']):
            for n in rv.keys() & values.keys():
                assert rq['hits'][n] == oq['hits'][n], 'Reference replay changed a frozen ranking'
        for n in rv:
            if n in values:
                np.testing.assert_array_equal(rv[n], values[n])
            reference_values.setdefault(n, []).append(rv[n])
        inputs[refpath.name] = sha(refpath)
        resources['referenceSeconds'] = resources.get('referenceSeconds', 0)+ref['seconds']
        resources['maximumRss'] = max(resources['maximumRss'], ref['peakRss'])
    values = {n: np.concatenate(v) for n, v in accumulated.items()}
    reference_values = {n: np.concatenate(v) for n, v in reference_values.items()}
    reference_rates = metrics(reference_values, all_ids)
    reference_comparisons = {n: compare(reference_values['keep/'+n.split('/')[-1]], v, all_ids)
                             for n, v in reference_values.items() if not n.startswith('keep/')}
    for method in ['vector', 'joint']:
        for mode in ['dense','default']:
            names = [n for n in values if n.startswith('random-'+method+'-') and n.endswith('/'+mode)]
            assert len(names) == 20
            values['random-'+method+'-mean/'+mode] = np.mean([values[n] for n in names], axis=0)
    rates = metrics(values, all_ids)
    seed_spread = {}
    for method in ['vector','joint']:
        for mode in ['dense','default']:
            rows = np.asarray([r['macro'] for n, r in rates.items() if
                n.startswith('random-'+method+'-') and not n.startswith('random-'+method+'-mean') and n.endswith('/'+mode)])
            seed_spread[method+'/'+mode] = {'minimum': rows.min(axis=0).tolist(),
                                           'maximum': rows.max(axis=0).tolist(),
                                           'std': rows.std(axis=0).tolist()}
    comparisons = {}
    for mode in ['dense','default']:
        for name in selection['finalists']:
            if name == 'keep':
                continue
            comparisons[name+'/'+mode+' vs keep'] = compare(values['keep/'+mode], values[name+'/'+mode], all_ids)
            if selection['recipes'][name]['method'] != 'vector':
                for comparator in [selection['strongestSimpler'][mode], 'core']:
                    if name != comparator:
                        comparisons[name+'/'+mode+' vs '+comparator] = compare(values[comparator+'/'+mode],
                                                                             values[name+'/'+mode], all_ids)
        for method in ['vector','joint']:
            nominee = selection['nominees'][method+'-attention']['dense']
            for comparator in [selection['strongestSimpler'][mode], 'matched-'+method, 'random-'+method+'-mean',
                               selection['nominees'][method+'-all'][mode]]:
                comparisons[nominee+'/'+mode+' vs '+comparator] = compare(values[comparator+'/'+mode],
                                                                          values[nominee+'/'+mode], all_ids)
    verification = read(directory/'verification.json')
    for row in verification['folds']:
        phase = 'candidates' if row['fold'] == 'development' else 'final'
        assert inputs[phase+'-'+row['fold']+'.json.gz'] == row['artifactSHA256']
    inputs['verification.json'] = sha(directory/'verification.json')
    decision = {
        'promote': False, 'productionChanged': False, 'advanceToPruneRefill': False,
        'reason': 'No frozen candidate clears the required practical and paired-interval improvement over current and the development-selected simpler comparator. Attention also lacks a supported advantage over its matched controls.',
        'promisingReference': 'reader-all-a0',
        'readerFinding': 'Dense complete@5 improves 1.1081pp over current, paired 95% CI [0.4904,1.8308]pp. The gain over the frozen simpler comparator is 0.8259pp, CI [-0.1877,1.9148]pp; the default-mode gain over current is 0.3561pp, CI [-0.1913,0.9138]pp. Retain as a candidate for new independent validation, without changing the current default.'
    }
    # Keep the written decision tied to the measured values and frozen rule.
    reader = comparisons['reader-all-a0/dense vs '+selection['strongestSimpler']['dense']]
    assert reader['delta'][1] < manifest['protocol']['selection']['minimumGain']
    assert reader['paired95CI'][1][0] < 0
    for n in selection['finalists']:
        if n not in ['keep','reader-all-a0']:
            assert comparisons[n+'/dense vs keep']['delta'][1] < manifest['protocol']['selection']['minimumGain']
    result = {'manifest': manifest, 'selection': selection, 'folds': folds, 'validation': rates,
              'comparisons': comparisons, 'resources': resources, 'audit': audit, 'artifactsSHA256': inputs,
              'verification': verification, 'decision': decision, 'randomSeedSpread': seed_spread,
              'metricOrder': ['complete1','complete5','firstHitEvidenceF1','firstHitTokens','topFiveTokens'],
              'referenceCurves': {'manifest': read(directory/'reference-curves-manifest.json'),
                                  'rates': reference_rates, 'comparisonsToCurrent': reference_comparisons}}
    out = HERE/'results/2026-12-01-context-reweight.json'
    out.write_text(json.dumps(result, indent=2)+'\n', encoding='utf8')
    def pct(x):
        return f'{x*100:.2f}'
    lines = [
        '# Core/context weighting and joint re-embedding',
        '',
        'Date: 2026-12-01. Follow-up to the [attention gate](2026-12-01-attention-neighbour-gate.md).',
        'This experiment changes only semantic centre ranking vectors. Chunks, displayed passages, queries, structural companions and reranking remain fixed.',
        '',
        '**Decision: keep the current 70/30 implementation. No candidate passed the agreed promotion rule; do not advance to full-window prune/refill from this result.** Production code is unchanged and this unsuccessful promotion experiment is left uncommitted.',
        '',
        'The development preference for 30% core / 70% neighbours did not generalize reliably: its validation dense complete@5 gain was 0.28pp (paired 95% CI −0.43 to +0.98), and its default-mode change was −0.01pp. The full validation curves show no stable replacement weight.',
        '',
        'Embedding exactly the displayed passage, with no separate core contribution, is the positive signal: dense complete@5 rose from 89.50% to 90.61%, a 1.11pp gain (CI +0.49 to +1.83). Its gain over the development-selected simpler 30/70 comparator was 0.83pp (CI −0.19 to +1.91), below the required practical margin and uncertain. With default reranking it gained 0.36pp (CI −0.19 to +0.91). This control was included before validation, although development preferred a blended reader embedding. It merits new validation rather than adoption from these reused folds.',
        '',
        'Attention selection did not establish an advantage over simpler selection or random dropping at its selected weights. The vector attention nominee gained 0.22pp over its random mean (CI −0.20 to +0.66); the joint-embedding attention nominee lost 0.08pp (CI −0.47 to +0.28).',
        '',
        '## Protocol',
        '',
        '- 100 development arms; core weights 100%, 90%, 70%, 50%, 30%, and 0%.',
        '- Vector blend: normalized core plus mean of normalized retained neighbour vectors. Both redistribution and removal-only policies are tested.',
        '- Joint blend: normalized core plus a separately embedded full retained-neighbours/core window. The extended window already contains the core; its coefficient is not an independent amount of contextual information.',
        '- Extended-only is the joint arm with 0% separate core weight.',
        '- Reader control embeds exactly the displayed passage, which may include more than the immediate neighbours. It is a distinct content control.',
        '- Attention and cosine thresholds drop approximately 25%, 50%, or 75% on development. Scores/thresholds are reused unchanged from the prior gate experiment.',
        '- One nominee per family and retrieval mode is frozen on development, with core/current and extended-only controls. No validation tuning.',
        '- Each dense attention nominee has 20 document/endpoint-stratified random gates and an exactly rate-matched cosine gate.',
        '- Whole eligible chunks are used for re-embedding. When no context survives, reuse the core. Inputs above 8,191 embedding tokens fall back to the core and are counted in the cached manifests.',
        '- Primary metric is equal-domain macro complete@5; complete@1 is a guardrail. Intervals use 2,000 paired source-cluster bootstrap replicates within domains.',
        '- Validation uses 2,126 questions across four previously used folds. These are follow-up results, not a new untouched test set.',
        '',
        '## Frozen validation results',
        '',
        '§keep§ is current 70/30; §core§ is core-only. §a30§ means 30% separate core coefficient; §d25§ means a 25% development drop target. §remove§ discards a term without increasing the survivor: the dense attention nominee uses 0.30C + 0.35N when one of an original pair survives, or 0.30C + 0.70N for an originally lone neighbour. Each result is normalized. If none survives, use C.',
        '',
        '| Arm | Dense complete@1 | Dense complete@5 | Default complete@1 | Default complete@5 |',
        '|---|---:|---:|---:|---:|'
    ]
    development_table = [
        '## Development weight curves',
        '',
        'Each cell is dense / default complete@5, in percent. These are development results used for selection; the frozen validation comparison follows.',
        '',
        '| Separate core coefficient | Existing neighbour vectors | Joint full-neighbour embedding | Displayed-passage embedding |',
        '|---|---:|---:|---:|'
    ]
    for alpha in manifest['protocol']['alphas']:
        cells = []
        for method in ['vector','joint','reader']:
            name = 'core' if alpha == 1 else next(n for n, r in selection['recipes'].items() if
                r['method'] == method and r['selector'] == 'all' and r['alpha'] == alpha)
            cells.append(' / '.join(pct(selection['development'][name+'/'+m]['macro'][1]) for m in ['dense','default']))
        development_table.append('| '+str(round(alpha*100))+'% | '+' | '.join(cells)+' |')
    development_table.extend(['', 'For vector blending, 0% means neighbour vectors alone. For re-embedding, 0% means the extended text embedding alone, which already contains the core.', ''])
    position = lines.index('## Frozen validation results')
    lines[position:position] = development_table
    for name in selection['finalists']:
        row = [pct(rates[name+'/'+m]['macro'][i])+'%' for m in ['dense','default'] for i in [0,1]]
        lines.append('| '+name+' | '+' | '.join(row)+' |')
    lines.extend(['', '## Plain weight curves on validation', '',
                  'Descriptive follow-up: these extra reference arms were added after seeing confirmation/fresh outcomes for the original finalists. No nominees or promotion decisions are selected from these curves. All shared arms reproduce the primary run; no new embedding calls were made.',
                  '',
                  '| Method | Separate core weight | Dense complete@1 | Dense complete@5 | Default complete@1 | Default complete@5 |',
                  '|---|---:|---:|---:|---:|---:|'])
    for method in ['vector','joint','reader']:
        for alpha in manifest['protocol']['alphas']:
            name = 'core' if alpha == 1 else next(n for n, r in selection['recipes'].items() if
                r['method'] == method and r['selector'] == 'all' and r['alpha'] == alpha)
            row = [pct(reference_rates[name+'/'+m]['macro'][i])+'%' for m in ['dense','default'] for i in [0,1]]
            lines.append('| '+method+' | '+str(round(alpha*100))+'% | '+' | '.join(row)+' |')
    lines.extend(['', '## Attention controls', '',
                  '| Attention nominee / comparator | Dense complete@5 change | Paired 95% interval | Default complete@5 change |',
                  '|---|---:|---:|---:|'])
    for method in ['vector','joint']:
        name = selection['nominees'][method+'-attention']['dense']
        for comp in [selection['strongestSimpler']['dense'], 'matched-'+method, 'random-'+method+'-mean']:
            d = comparisons[name+'/dense vs '+comp]
            # Simpler comparator chosen in dense mode is also evaluated with default reranking.
            c = compare(values[comp+'/default'], values[name+'/default'], all_ids)
            lo, hi = d['paired95CI'][1]
            lines.append(f'| {name} / {comp} | {pct(d["delta"][1])}pp | [{pct(lo)}, {pct(hi)}]pp | {pct(c["delta"][1])}pp |')
    lines.extend(['', 'Random-seed spread (all 20 seeds; none selected):', '',
                  '| Recipe / mode | Mean complete@5 | Minimum | Maximum |',
                  '|---|---:|---:|---:|'])
    for key, spread in seed_spread.items():
        method, mode = key.split('/')
        mean = rates['random-'+method+'-mean/'+mode]['macro'][1]
        lines.append('| '+key+' | '+pct(mean)+'% | '+pct(spread['minimum'][1])+'% | '+pct(spread['maximum'][1])+'% |')
    lines.extend(['', '## Dense top-five changes by domain', '',
                  'Changes from current 70/30 in percentage points. These use the development-selected dense nominees.',
                  '',
                  '| Domain | Plain vectors | Attention vectors | Plain joint | Attention joint |',
                  '|---|---:|---:|---:|---:|'])
    for domain, baseline in rates['keep/dense']['domains'].items():
        cells = []
        for f in ['vector-all','vector-attention','joint-all','joint-attention']:
            n = selection['nominees'][f]['dense']
            cells.append(pct(rates[n+'/dense']['domains'][domain][1]-baseline[1]))
        lines.append('| '+domain+' | '+' | '.join(cells)+' |')
    lines.extend(['', '## Development choices', '', '| Family | Dense nominee | Default nominee |',
                  '|---|---|---|'])
    for f, v in selection['nominees'].items():
        lines.append(f'| {f} | {v["dense"]} | {v["default"]} |')
    lines.extend(['', '## Passage diagnostics with default reranking', '',
                  'Every method returns the same passage for a given chunk. Ranking can change the average length of the returned passages. These diagnostics use the actual returned text; the JSON includes both retrieval modes.',
                  '',
                  '| Arm | First-hit evidence F1 | Mean first-hit tokens | Mean top-five tokens |',
                  '|---|---:|---:|---:|'])
    diagnostic_names = list(dict.fromkeys(['keep','core']+
        [n['dense'] for n in selection['nominees'].values()]+['reader-all-a0']))
    for n in diagnostic_names:
        metric = rates[n+'/default']['macro']
        lines.append(f'| {n} | {pct(metric[2])}% | {metric[3]:.1f} | {metric[4]:.1f} |')
    lines.extend(['', '## Cost and reproducibility', '',
                  f'- {resources["newInputs"]:,} new embedding inputs; {resources["newTokens"]:,} provider-reported input tokens in {resources["apiRequests"]} requests, including the drift audit.',
                  f'- Fresh/frozen vector drift audit: {len(audit["results"])} inputs, minimum cosine {min(r["cosine"] for r in audit["results"]):.10f}.',
                  '- Before retrieval, one audit input narrowly missed the initial 0.99999 heuristic (0.999985); the other 13 exceeded 0.9999995. The threshold was amended to 0.9999 before any retrieval outcomes were inspected. The original failed audit is retained; tiny gains should be treated cautiously.',
                  f'- Aggregate preparation/embedding/evaluation time: {resources["evaluationSeconds"]:.1f}s; largest process RSS {resources["maximumRss"]/1048576:.0f} MiB.',
                  f'- Additional reference-curve process time: {resources["referenceSeconds"]:.1f}s, with zero new embedding calls.',
                  '- Production 70/30 parity checked for every development and validation query, in both modes, including scores, passages and citations.',
                  '- Current and core-only controls also reproduce the prior attention-gate study on all 2,884 questions in both modes, with identical returned passages and citations.',
                  '- Validation had zero over-limit joint/reader embedding windows. No-context cases use the original core without a provider call.',
                  '- Validation checks: production type checks and all 213 tests passed; 18 attention/reweight benchmark checks passed, including direct vector arithmetic, exact all-keep ties, one-neighbour cases, cancellation and provider-limit fallback.',
                  '- Core/query vectors and source/chunk geometry match the prior frozen experiment. Cache batch hashes, dimensions and input records are checked before reuse.',
                  '- Each API phase has an exact missing-input allowlist and numeric token allowance frozen before requests, under a 20-million-token overall ceiling.',
                  f'- Run directory: §benchmarks/.cache/context-reweight/{directory.name}§.',
                  '- [Machine-readable results](2026-12-01-context-reweight.json) include every development arm, validation fold, random seed, domain and paired comparison.',
                  '',
                  '## Limits',
                  '',
                  'The attention gate still judges whole neighbours from their boundary sentences within a 256-token MiniLM window. It failed the earlier relation-fixture gate. This tests weighting and whole-neighbour selection, not sentence-level prune/refill or longer-context attention.',
                  'No new attention inference is needed: this study reuses the frozen query-independent boundary scores. New joint embeddings are computed once per distinct text and shared across all weight values.',
                  'A minimum worthwhile dense gain is 1pp complete@5 with a paired interval excluding zero, at most 0.5pp complete@1 loss, and support with default reranking. Similar scores favour the simpler approach.',
                  '',
                  '## Reproduction',
                  '',
                  'Requires the existing frozen corpus/query/core caches, the prior attention-gate artifacts, Node and Python with NumPy. Missing joint embeddings use the existing OpenAI provider credentials; exact input allowances are written before calls and capped by the protocol.',
                  '',
                  '§§§sh',
                  'node benchmarks/context-reweight-run.mjs development candidates',
                  'python benchmarks/context-reweight-report.py select benchmarks/.cache/context-reweight/'+directory.name,
                  'node benchmarks/context-reweight-run.mjs confirmation final',
                  'node benchmarks/context-reweight-run.mjs fresh final',
                  'node benchmarks/context-reweight-run.mjs holdout final',
                  'node benchmarks/context-reweight-run.mjs replication final',
                  'node benchmarks/context-fusion-curves.mjs confirmation',
                  'node benchmarks/context-fusion-curves.mjs fresh',
                  'node benchmarks/context-fusion-curves.mjs holdout',
                  'node benchmarks/context-fusion-curves.mjs replication',
                  'python benchmarks/context-reweight-report.py report benchmarks/.cache/context-reweight/'+directory.name,
                  'node --test benchmarks/context-reweight-checks.mjs',
                  '§§§',
                  ''])
    (HERE/'results/2026-12-01-context-reweight.md').write_text('\n'.join(lines).replace('§', chr(96)), encoding='utf8')
    print('Saved', out)
    for n in selection['finalists']:
        print(n, 'dense', [round(x*100,3) for x in rates[n+'/dense']['macro'][:2]],
              'default', [round(x*100,3) for x in rates[n+'/default']['macro'][:2]])
    print('Resources', resources)

if __name__ == '__main__':
    action, directory = sys.argv[1], Path(sys.argv[2]).resolve()
    {'select': select, 'report': report}[action](directory)
