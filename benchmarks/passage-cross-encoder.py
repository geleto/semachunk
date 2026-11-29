"""Score full reader passages with a pinned, local MS MARCO cross-encoder."""
import argparse
import collections
import gzip
import hashlib
import json
import math
import sqlite3
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

WORK=Path(__file__).resolve().parent/'.cache/passage-reranking'
if (WORK/'runtime').exists():
    sys.path.insert(0,str(WORK/'runtime'))
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

MODELS={
    'tiny':('ms-marco-TinyBERT-L2-v2','81d1926f67cb8eee2c2be17ca9f793c7c3bd20cc','7497b40504d425ef6482693039690106dca4f1f8d88fb5c4aedd63e73ed6ef68'),
    'mini':('ms-marco-MiniLM-L6-v2','233902d25c440f23af6f7d6e94d2946bac0bee0a','3573b6b9593cb2f75987a31815d409ca3dd8808629118fd20451bb1a5d90cec7'),
}
MODELS['tiny512']=MODELS['tiny']
TOKENIZER_SHA='d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66'
OVERLAP=64


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def pinned_asset(directory,repo,revision,remote,checksum):
    path=directory/Path(remote).name
    if not path.exists():
        directory.mkdir(parents=True,exist_ok=True)
        url=f'https://huggingface.co/cross-encoder/{repo}/resolve/{revision}/{remote}'
        with urllib.request.urlopen(url,timeout=120) as response:
            content=response.read()
        if hashlib.sha256(content).hexdigest()!=checksum:
            raise ValueError(f'Unexpected checksum for {url}')
        with tempfile.NamedTemporaryFile(dir=directory,delete=False) as tmp:
            tmp.write(content)
        Path(tmp.name).replace(path)
    if hashlib.sha256(path.read_bytes()).hexdigest()!=checksum:
        raise ValueError(f'Unexpected checksum for {path}')
    return path


class Reranker:
    def __init__(self,name,threads):
        model,revision,expected=MODELS[name]
        self.window=512 if name=='tiny512' else 384
        directory=WORK/'weights'/model
        weights=pinned_asset(directory,model,revision,'onnx/model_qint8_avx512_vnni.onnx',expected)
        vocab=pinned_asset(directory,model,revision,'tokenizer.json',TOKENIZER_SHA)
        self.tok=Tokenizer.from_file(str(vocab))
        self.tok.no_padding()
        self.tok.no_truncation()
        opts=ort.SessionOptions()
        opts.intra_op_num_threads=threads
        opts.inter_op_num_threads=1
        opts.add_session_config_entry('session.intra_op.allow_spinning','0')
        self.session=ort.InferenceSession(str(weights),sess_options=opts,providers=['CPUExecutionProvider'])
        self.cls,self.sep=[self.tok.token_to_id(t) for t in ['[CLS]','[SEP]']]

    def encode(self,text):
        return np.asarray(self.tok.encode(text,add_special_tokens=False).ids,dtype=np.int64)

    def segments(self,q,p):
        # Balanced windows avoid an arbitrarily short last fragment. Every token is seen.
        cap=self.window-len(q)-3
        if cap<=OVERLAP:
            raise ValueError('Question leaves too little room for the passage')
        if len(p)<=cap:
            return [(q,p)]
        n=math.ceil((len(p)-OVERLAP)/(cap-OVERLAP))
        size=math.ceil((len(p)+(n-1)*OVERLAP)/n)
        starts=[round(j*(len(p)-size)/(n-1)) for j in range(n)]
        assert size<=cap and starts[0]==0 and starts[-1]+size==len(p)
        assert all(b<=a+size for a,b in zip(starts,starts[1:]))
        return [(q,p[a:a+size]) for a in starts]

    def predict(self,pairs):
        n=max(len(q)+len(p)+3 for q,p in pairs)
        ids=np.zeros((len(pairs),n),dtype=np.int64)
        masks=np.zeros_like(ids)
        types=np.zeros_like(ids)
        for i,(q,p) in enumerate(pairs):
            start=len(q)+2
            end=start+len(p)
            ids[i,0]=self.cls
            ids[i,1:start-1]=q
            ids[i,start-1]=self.sep
            ids[i,start:end]=p
            ids[i,end]=self.sep
            types[i,start:end+1]=1
            masks[i,:end+1]=1
        out=self.session.run(None,{'input_ids':ids,'attention_mask':masks,'token_type_ids':types})[0].reshape(-1)
        assert len(out)==len(pairs) and np.isfinite(out).all()
        return out


def open_scores(name):
    stem='tiny-512' if name=='tiny512' else name+'-384'
    db=sqlite3.connect(WORK/(stem+'-v1.sqlite'))
    db.execute('create table if not exists scores(q text, p text, score real, segments integer, primary key(q,p)) without rowid')
    return db


def run(scope,name,model,db,batch,depth,directory):
    data=json.loads(gzip.decompress((directory/(scope+'-shortlist.json.gz')).read_bytes()))
    existing=set(db.execute('select q,p from scores'))
    qtexts={}
    todo=set()
    for row in data['questions']:
        q=digest(row['text'])
        qtexts[q]=row['text']
        for hits in row['lists'].values():
            for vi,_,_ in hits[:depth]:
                key=(q,data['views'][vi]['text'])
                if key not in existing:
                    todo.add(key)
    todo=sorted(todo)
    ptok={k:model.encode(data['passages'][k]) for k in {p for _,p in todo}}
    qtok={k:model.encode(qtexts[k]) for k in {q for q,_ in todo}}
    started=time.perf_counter()
    for off in range(0,len(todo),512):
        keys=todo[off:off+512]
        jobs=[]
        for i,(q,p) in enumerate(keys):
            for qs,ps in model.segments(qtok[q],ptok[p]):
                jobs.append((len(qs)+len(ps),i,(qs,ps)))
        jobs.sort(key=lambda x:x[0])
        result=np.full(len(keys),-np.inf)
        pieces=collections.Counter()
        for j in range(0,len(jobs),batch):
            group=jobs[j:j+batch]
            for (_,i,_),val in zip(group,model.predict([t for _,_,t in group])):
                result[i]=max(result[i],val)
                pieces[i]+=1
        with db:
            db.executemany('insert or ignore into scores values(?,?,?,?)',[(q,p,float(result[i]),pieces[i]) for i,(q,p) in enumerate(keys)])
        if off%4096==0 or off+len(keys)==len(todo):
            print(name,scope,off+len(keys),'/',len(todo),'new pairs;',round(time.perf_counter()-started,1),'seconds',flush=True)


def latency(model,name,batch):
    data=json.loads(gzip.decompress((WORK/'shared-holdout-shortlist.json.gz').read_bytes()))
    groups=collections.defaultdict(list)
    for q in data['questions']:
        groups[q['id'][0]].append(q)
    rng=np.random.default_rng(58431)
    cases=[group[i] for group in groups.values() for i in rng.choice(len(group),size=min(12,len(group)),replace=False)]
    result={}
    for depth in [5,10]:
        samples=[]
        for q in [cases[0],*cases]:
            texts=[data['passages'][data['views'][v]['text']] for v,_,_ in q['lists']['blocks'][:depth]]
            assert len(texts)==depth
            start=time.perf_counter()
            query=model.encode(q['text'])
            jobs=[s for text in texts for s in model.segments(query,model.encode(text))]
            jobs.sort(key=lambda s:len(s[0])+len(s[1]))
            for i in range(0,len(jobs),batch):
                model.predict(jobs[i:i+batch])
            samples.append(1000*(time.perf_counter()-start))
        result[depth]=dict(questions=len(cases),medianMs=float(np.median(samples[1:])),p95Ms=float(np.quantile(samples[1:],.95)))
    (WORK/(name+'-latency.json')).write_text(json.dumps(result,indent=2))
    print(name,'warm CPU latency',result,flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('model',choices=MODELS)
    parser.add_argument('scopes',nargs='*',default=['development','confirmation','fresh','shared-fresh','holdout','shared-holdout'])
    parser.add_argument('--threads',type=int,default=4)
    parser.add_argument('--batch',type=int,default=8)
    parser.add_argument('--depth',type=int,choices=[5,10],default=10)
    parser.add_argument('--shortlists',type=Path,default=WORK)
    parser.add_argument('--latency',action='store_true')
    args=parser.parse_args()
    model=Reranker(args.model,args.threads)
    if args.latency:
        latency(model,args.model,args.batch)
    else:
        with open_scores(args.model) as db:
            for scope in args.scopes:
                run(scope,args.model,model,db,args.batch,args.depth,args.shortlists)
