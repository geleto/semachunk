"""Replay the frozen position fixtures with A/V features; no scorer selection."""
import gzip,json,runpy,sys,time
from pathlib import Path

HERE=Path(__file__).resolve().parent
LIB=runpy.run_path(str(HERE/'attention-refine-features.py'))
np,ort,sha,read=[LIB[k] for k in ['np','ort','sha','read']]

def main(directory):
    manifest=read(directory/'manifest.json')
    modeldir=HERE/'.cache/attention-refine/model'
    assert read(modeldir/'manifest.json')==manifest['model']
    assert sha(modeldir/'values.onnx')==manifest['model']['instrumentedSHA256']
    prior=HERE/'.cache/preview-prune'/manifest['protocol']['parent']
    inputs=read(prior/'geometry-probe-inputs.json')
    original=read(HERE/'results/2026-12-02-attention-geometry-probe.json')
    assert inputs['inputHash']==original['inputHash']
    destination=directory/'geometry-probe-features.json.gz'
    if destination.exists():
        saved=LIB['zipped'](destination)
        assert saved['inputHash']==inputs['inputHash'] and saved['stamp']==manifest['stamp']
        assert saved['codeSHA256']==sha(Path(__file__))
        print('Cached',destination);return
    key=lambda r:tuple(r[k] for k in ['id','target','placement','kind'])
    scores={key(r):r['score'] for r in original['rows']}
    options=ort.SessionOptions();options.intra_op_num_threads=4;options.inter_op_num_threads=1
    session=ort.InferenceSession(str(modeldir/'values.onnx'),options,providers=['CPUExecutionProvider'])
    weights=np.load(modeldir/'weights.npz');rows=[];started=time.perf_counter();model_seconds=0;error=0
    for row in inputs['inputs']:
        window=row['window'];ids=np.asarray([window['ids']],dtype=np.int64);t=time.perf_counter()
        outputs=session.run(None,{'input_ids':ids,'attention_mask':np.ones_like(ids),'token_type_ids':np.zeros_like(ids)})
        model_seconds+=time.perf_counter()-t
        p={**window,'source':row['id'],'coreIndex':0,'coreUnits':['core'],
           'units':[{'key':'candidate','attention':scores[key(row)]}]}
        units,e=LIB['stats_for'](outputs,p,weights);error=max(error,e)
        rows.append({**{k:v for k,v in row.items() if k!='window'},'tokens':len(window['ids']),
                     'coreTokens':len(window['groups']['core']),
                     'attention':scores[key(row)],'features':units[0]})
        del outputs
    saved={'stamp':manifest['stamp'],'inputHash':inputs['inputHash'],'codeSHA256':sha(Path(__file__)),
           'featureCodeSHA256':sha(HERE/'attention-refine-features.py'),'rows':rows,
           'stats':{'calls':len(rows),'modelSeconds':model_seconds,'seconds':time.perf_counter()-started,
                    'peakRss':LIB['rss'](),'maximumCachedAttentionError':error},
           'note':'Fixed diagnostic fixtures only. These features do not select a recipe or threshold.'}
    destination.write_bytes(gzip.compress(json.dumps(saved,separators=(',',':')).encode()))
    print('Saved',destination,json.dumps(saved['stats']),flush=True)

if __name__=='__main__':main(Path(sys.argv[1]).resolve())
