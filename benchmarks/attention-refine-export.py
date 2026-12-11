"""Expose existing V/projection tensors without replacing weights or operators."""
import hashlib,json,sys
from pathlib import Path
import numpy as np
import onnx
from onnx import helper,numpy_helper,TensorProto
import onnxruntime as ort

HERE=Path(__file__).resolve().parent
SOURCE=HERE/'.cache/attention-context/models/dbernsohn/all-MiniLM-L6-v2-onnx/65821ebb10175e899c85de85789694e29222a8e5/onnx/model.onnx'
DEST=HERE/'.cache/attention-refine/model';DEST.mkdir(parents=True,exist_ok=True)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
model=onnx.load(SOURCE);initializers={x.name:numpy_helper.to_array(x) for x in model.graph.initializer}
weights={};names=[]
for layer in range(6):
    prefix=f'/base/encoder/layer.{layer}/attention/'
    av=next(n for n in model.graph.node if n.name==prefix+'self/MatMul_1')
    assert av.input[0]==f'attentions.{layer}'
    value=av.input[1]
    proj=next(n for n in model.graph.node if n.name==prefix+'output/dense/MatMul')
    weight=np.asarray(initializers[proj.input[1]]);assert weight.shape==(384,384)
    weights['output_'+str(layer)]=weight
    model.graph.output.extend([helper.make_tensor_value_info(value,TensorProto.FLOAT,['batch',12,'sequence',32]),
        helper.make_tensor_value_info(proj.output[0],TensorProto.FLOAT,['batch','sequence',384])])
    names.append({'value':value,'projection':proj.output[0]})
onnx.checker.check_model(model)
target=DEST/'values.onnx';onnx.save(model,target)
np.savez(DEST/'weights.npz',**weights)
options=ort.SessionOptions();options.intra_op_num_threads=4;options.inter_op_num_threads=1
original=ort.InferenceSession(str(SOURCE),options,providers=['CPUExecutionProvider'])
instrumented=ort.InferenceSession(str(target),options,providers=['CPUExecutionProvider'])
rng=np.random.default_rng(20261202);checks=[]
for width in [8,128,512]:
    ids=rng.integers(1000,20000,size=(1,width),dtype=np.int64);ids[0,0]=101;ids[0,-1]=102
    feed={'input_ids':ids,'attention_mask':np.ones_like(ids),'token_type_ids':np.zeros_like(ids)}
    a=original.run(None,feed);b=instrumented.run(None,feed)
    errors=[float(np.max(np.abs(x-y))) for x,y in zip(a,b[:7])]
    assert max(errors)<1e-5,errors
    reconstruction=[]
    for layer in range(6):
        A,V,Y=b[1+layer][0],b[7+2*layer][0],b[8+2*layer][0]
        rebuilt=(A@V).transpose(1,0,2).reshape(width,384)@weights['output_'+str(layer)]
        err=float(np.max(np.abs(rebuilt-Y)));assert err<5e-5,err
        reconstruction.append(err)
        W=weights['output_'+str(layer)].reshape(12,32,384)
        gram=W@W.transpose(0,2,1)
        norms=np.sqrt(np.maximum(0,np.sum((V@gram)*V,axis=-1)))
        direct=np.linalg.norm(V@W,axis=-1)
        assert np.allclose(norms,direct,atol=1e-5,rtol=1e-5)
    checks.append({'tokens':width,'outputMaxErrors':errors,'projectionMaxErrors':reconstruction})
manifest={'sourceSHA256':sha(SOURCE),'instrumentedSHA256':sha(target),'weightsSHA256':sha(DEST/'weights.npz'),
    'exportCodeSHA256':sha(Path(__file__)),'dependencies':{x:__import__(x).__version__ for x in ['numpy','onnx','onnxruntime']},
    'requirementsSHA256':sha(HERE/'attention-refine-requirements.txt'),'python':sys.version,'names':names,'checks':checks}
(DEST/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf8')
print('Instrumented model verified at 8/128/512 tokens; max unchanged-output error:',max(e for c in checks for e in c['outputMaxErrors']))
