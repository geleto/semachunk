import assert from 'node:assert/strict';
import {join} from 'node:path';
import {AutoTokenizer, AutoModel, Tensor, env} from '@huggingface/transformers';
import {root,peakRssBytes} from '../attention-context-common.mjs';

export async function selectorTokenizer(protocol) {
    env.cacheDir = join(root,'models');
    const {model,revision} = protocol.selector;
    const tokenizer = await AutoTokenizer.from_pretrained(model,{revision});
    const keep = new Set(protocol.selector.punctuationKeep);
    const special = new Set(tokenizer.all_special_ids);
    // Use the pinned vocabulary, rather than decoded concatenated text.
    const vocabulary = new Map([...tokenizer.get_vocab()].map(([piece,id])=>[id,piece]));
    const token = id => vocabulary.get(id);
    const encode = text => tokenizer.encode(text,{add_special_tokens:false});
    function scoreable(id) {
        if(special.has(id)) return false;
        const piece = token(id);
        assert.equal(typeof piece,'string','Tokenizer vocabulary lookup unavailable');
        const content = piece.replace(/^##/u,'');
        return !!content && (!/^\p{P}+$/u.test(content) || [...content].some(c=>keep.has(c)));
    }
    function assemble(slices, budget=protocol.selector.maxTokens) {
        const text=slices.map(s=>s.text).join('');
        const ids=[], membership=[];
        for(const slice of slices) {
            const part=encode(slice.text);
            ids.push(...part);
            membership.push(...part.map(id=>slice.unit!==undefined && scoreable(id) ? slice.unit : null));
        }
        assert.deepEqual(ids,encode(text),'Unit/gap tokenization mismatch');
        const full=tokenizer.encode(text,{add_special_tokens:true});
        assert.equal(full.length,ids.length+2,'Unexpected special-token template');
        assert.deepEqual(full.slice(1,-1),ids,'Unexpected special-token placement');
        const groups=new Map();
        membership.forEach((u,i)=>{if(u!==null){if(!groups.has(u))groups.set(u,[]);groups.get(u).push(i+1);}});
        return {text,ids:full,groups:Object.fromEntries(groups),fits:full.length<=budget};
    }
    return {tokenizer,encode,scoreable,assemble,token};
}

export async function attentionModel(protocol) {
    env.cacheDir=join(root,'models');
    const {model,revision,dtype,device,threads}=protocol.selector;
    const network=await AutoModel.from_pretrained(model,{
        revision,dtype,device,session_options:{intraOpNumThreads:threads,interOpNumThreads:1}
    });
    let calls=0,ms=0,peakRss=peakRssBytes();
    async function forward(window) {
        assert.ok(window.fits);
        const W=window.ids.length;
        const inputs={
            input_ids:new Tensor('int64',BigInt64Array.from(window.ids,BigInt),[1,W]),
            attention_mask:new Tensor('int64',new BigInt64Array(W).fill(1n),[1,W]),
            token_type_ids:new Tensor('int64',new BigInt64Array(W),[1,W])
        };
        const start=performance.now();
        const output=await network(inputs);
        calls++; ms+=performance.now()-start;
        peakRss=Math.max(peakRss,peakRssBytes());
        for(let l=0;l<6;l++) assert.deepEqual(output['attentions.'+l]?.dims,[1,12,W,W],'Missing attention output');
        return {output,dispose(){
            for(const t of Object.values(output)) t?.dispose?.();
            for(const t of Object.values(inputs)) t.dispose();
        }};
    }
    async function contract(window) {
        const result=await forward(window), W=window.ids.length, layers=[];
        try {
            for(let l=0;l<6;l++) {
                const data=result.output['attentions.'+l].data;
                let maxError=0,min=Infinity,max=-Infinity;
                for(let h=0;h<12;h++) for(let i=0;i<W;i++) {
                    let sum=0;
                    for(let j=0;j<W;j++) {
                        const x=data[(h*W+i)*W+j];
                        assert.ok(Number.isFinite(x) && x>=0,'Invalid attention probability');
                        sum+=x;min=Math.min(min,x);max=Math.max(max,x);
                    }
                    maxError=Math.max(maxError,Math.abs(sum-1));
                }
                assert.ok(maxError<1e-4,'Attention rows do not sum to one');
                layers.push({layer:l,shape:[1,12,W,W],min,max,maxRowSumError:maxError});
            }
        } finally {result.dispose();}
        return {layers,...stats()};
    }
    function stats(){return {calls,modelMs:ms,peakRss};}
    return {forward,contract,stats,close:()=>network.dispose()};
}

export function pairScore(output, W, a, b, layers) {
    if(!a?.length || !b?.length) return null;
    let sum=0;
    for(const l of layers) {
        const data=output['attentions.'+l].data;
        for(let h=0;h<12;h++) for(const i of a) for(const j of b) {
            sum+=data[(h*W+i)*W+j]+data[(h*W+j)*W+i];
        }
    }
    return W*sum/(2*layers.length*12*a.length*b.length);
}

export function boundaryScore(output, window, left, right, layers) {
    let best=null;
    for(const a of left) for(const b of right) {
        const score=pairScore(output,window.ids.length,window.groups[a],window.groups[b],layers);
        if(score!==null && (best===null || score>best))best=score;
    }
    return best;
}

export function attentionDiagnostics(output,window,left,right,layers) {
    let strongest=null;
    for(const a of left)for(const b of right) {
        const score=pairScore(output,window.ids.length,window.groups[a],window.groups[b],layers);
        if(score!==null && (!strongest||score>strongest.score))strongest={left:a,right:b,score};
    }
    const valid=new Set(Object.values(window.groups).flat()),W=window.ids.length,excludedMass=[];
    for(let l=0;l<6;l++) {
        const data=output['attentions.'+l].data;
        let sum=0;
        for(let h=0;h<12;h++)for(const i of valid)for(let j=0;j<W;j++)
            if(!valid.has(j))sum+=data[(h*W+i)*W+j];
        excludedMass.push(sum/(12*valid.size));
    }
    return {strongest,excludedMass};
}
