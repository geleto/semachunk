"""Cache pair-level directed A and projected-value statistics for later mixtures."""
import os
os.environ['OPENBLAS_NUM_THREADS']='1'
os.environ['OMP_NUM_THREADS']='1'
import ctypes,gzip,hashlib,json,sys,time
from pathlib import Path
import numpy as np
import onnxruntime as ort

HERE=Path(__file__).resolve().parent
def read(p):return json.loads(p.read_bytes())
def zipped(p):return json.loads(gzip.decompress(p.read_bytes()))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
class Memory(ctypes.Structure):
    _fields_=[('cb',ctypes.c_ulong),('PageFaultCount',ctypes.c_ulong)]+[(x,ctypes.c_size_t) for x in ['PeakWorkingSetSize','WorkingSetSize','QuotaPeakPagedPoolUsage','QuotaPagedPoolUsage','QuotaPeakNonPagedPoolUsage','QuotaNonPagedPoolUsage','PagefileUsage','PeakPagefileUsage']]
def rss():
    m=Memory();m.cb=ctypes.sizeof(m)
    handle=ctypes.windll.kernel32.GetCurrentProcess;handle.restype=ctypes.c_void_p
    get=ctypes.windll.psapi.GetProcessMemoryInfo;get.argtypes=[ctypes.c_void_p,ctypes.c_void_p,ctypes.c_ulong]
    assert get(handle(),ctypes.byref(m),m.cb)
    return m.PeakWorkingSetSize
def stats_for(outputs,p,weights):
    width=len(p['ids']);core=p['coreUnits'];context=[u['key'] for u in p['units']]
    keys=core+context;groups=[np.asarray(p['groups'][k],dtype=int) for k in keys]
    valid=np.asarray(sorted({i for indices in p['groups'].values() for i in indices}),dtype=int)
    n=len(keys);ncore=len(core);content=len(valid)
    raw=np.zeros((6,n,n));renorm=np.zeros_like(raw);vnorm=np.zeros_like(raw);vshare=np.zeros_like(raw)
    vector=None
    for layer in range(6):
        A=outputs[1+layer][0];V=outputs[7+2*layer][0];Y=outputs[8+2*layer][0]
        assert A.shape==(12,width,width) and V.shape==(12,width,32)
        W=weights['output_'+str(layer)];Wh=W.reshape(12,32,384);G=Wh@Wh.transpose(0,2,1)
        norms=np.sqrt(np.maximum(0,np.sum((V@G)*V,axis=-1)))
        normscale=np.maximum(norms[:,valid].mean(axis=1,keepdims=True),1e-8)
        contentmass=np.maximum(A[:,:,valid].sum(axis=2),1e-8)
        valuemass=np.maximum((A[:,:,valid]*norms[:,None,valid]).sum(axis=2),1e-8)
        # Averaging query rows first is exactly the original token-pair mean.
        qraw=np.stack([A[:,indices,:].mean(axis=1,dtype=np.float64) for indices in groups],axis=1)
        qrenorm=np.stack([(A[:,indices,:]/contentmass[:,indices,None]).mean(axis=1,dtype=np.float64) for indices in groups],axis=1)
        qvalue=np.stack([(A[:,indices,:]/valuemass[:,indices,None]).mean(axis=1,dtype=np.float64) for indices in groups],axis=1)
        for j,indices in enumerate(groups):
            raw[layer,:,j]=width*qraw[:,:,indices].mean(axis=(0,2))
            renorm[layer,:,j]=content*qrenorm[:,:,indices].mean(axis=(0,2))
            vnorm[layer,:,j]=width*(qraw[:,:,indices]*norms[:,None,indices]/normscale[:,:,None]).mean(axis=(0,2))
            vshare[layer,:,j]=content*(qvalue[:,:,indices]*norms[:,None,indices]).mean(axis=(0,2))
        if layer==5:
            contributions=np.stack([qraw[:,:,indices]@V[:,indices,:] for indices in groups],axis=2)
            # h,source-unit,destination-unit,head-dim -> complete projected contribution.
            projected=contributions.transpose(1,2,0,3).reshape(n,n,384)@W
            reference=np.asarray([np.linalg.norm(Y[indices].mean(axis=0)) for indices in groups])
            vector=np.linalg.norm(projected,axis=-1)/np.maximum(reference[:,None],1e-8)
            vector*=width/np.asarray([len(x) for x in groups])[None,:]
            reconstructed=projected.sum(axis=1)
            expected=np.asarray([Y[indices].mean(axis=0) for indices in groups])
            # groups omit specials/punctuation, so add omitted destinations to reconstruct all.
            covered={int(i) for indices in groups for i in indices};missing=np.asarray([i for i in range(width) if i not in covered])
            if len(missing):
                extra=(qraw[:,:,missing]@V[:,missing,:]).transpose(1,0,2).reshape(n,384)@W
                reconstructed+=extra
            assert np.allclose(reconstructed,expected,atol=5e-5,rtol=5e-5)
    units=[];max_error=0
    for j,u in enumerate(p['units'],ncore):
        pairs=[]
        for i in range(ncore):
            a,b=groups[i],groups[j]
            pair={'coreKey':core[i],'gap':int(max(0,int(a.min())-int(b.max())-1,int(b.min())-int(a.max())-1))}
            for name,m in [('raw',raw),('renorm',renorm),('vnorm',vnorm),('vshare',vshare)]:
                pair[name]=np.stack([m[:,i,j],m[:,j,i]],axis=1).tolist()
            pair['vvector']=[[float(vector[i,j]),float(vector[j,i])]]
            assert all(np.isfinite(x) and x>=0 for name in ['raw','renorm','vnorm','vshare','vvector'] for row in pair[name] for x in row)
            pairs.append(pair)
        current=max(np.asarray(pair['raw']).mean() for pair in pairs)
        error=abs(current-u['attention']);max_error=max(max_error,error)
        assert error<1e-5,(p['source'],p['coreIndex'],u['key'],error)
        assert (current>=.5)==(u['attention']>=.5),'Operating-point parity changed'
        units.append({'key':u['key'],'pairs':pairs})
    return units,max_error

def main(directory,fold):
    manifest=read(directory/'manifest.json');modeldir=HERE/'.cache/attention-refine/model'
    assert read(modeldir/'manifest.json')==manifest['model']
    assert sha(modeldir/'values.onnx')==manifest['model']['instrumentedSHA256']
    inputfile=directory/f'inputs-{fold}.json.gz';data=zipped(inputfile);assert data['stamp']==manifest['stamp']
    target=directory/f'features-{fold}.json.gz'
    if target.exists():
        saved=zipped(target);assert saved['inputHash']==data['inputHash'] and saved['stamp']==manifest['stamp'];print('Cached',target);return
    options=ort.SessionOptions();options.intra_op_num_threads=4;options.inter_op_num_threads=1
    session=ort.InferenceSession(str(modeldir/'values.onnx'),options,providers=['CPUExecutionProvider'])
    weights=np.load(modeldir/'weights.npz');rows=[];started=time.perf_counter();model_seconds=0;calls=0;maxerror=0
    for p in data['inputs']:
        if p['reason']:continue
        ids=np.asarray([p['ids']],dtype=np.int64);t=time.perf_counter()
        outputs=session.run(None,{'input_ids':ids,'attention_mask':np.ones_like(ids),'token_type_ids':np.zeros_like(ids)})
        model_seconds+=time.perf_counter()-t;calls+=1
        units,error=stats_for(outputs,p,weights);maxerror=max(maxerror,error)
        rows.append({'source':p['source'],'coreIndex':p['coreIndex'],'inputHash':p['inputHash'],'units':units})
        del outputs
        assert rss()<=2147483648,'Feature memory cap exceeded'
        assert time.perf_counter()-started<=3600,'Feature time cap exceeded'
        if calls%50==0:print(fold,'features',calls,flush=True)
    out={'stamp':manifest['stamp'],'inputHash':data['inputHash'],'inputFileSHA256':sha(inputfile),'rows':rows,
        'stats':{'calls':calls,'modelSeconds':model_seconds,'seconds':time.perf_counter()-started,'peakRss':rss(),'maximumCachedAttentionError':maxerror}}
    target.write_bytes(gzip.compress(json.dumps(out,separators=(',',':')).encode()))
    print('Saved',target,json.dumps(out['stats']),flush=True)
if __name__=='__main__':main(Path(sys.argv[1]).resolve(),sys.argv[2])
