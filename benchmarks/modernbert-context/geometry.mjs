import assert from 'node:assert/strict';
import {readFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {sourceSpans,sliceView,covers} from '../../src/citations.js';
import {openTokenizer} from '../encoder.mjs';
import {context} from '../attention-context-common.mjs';
import {sourceItems,readOnlyBank,buildSource} from '../attention-context-data.mjs';
import {locateCore} from '../preview-prune-geometry.mjs';
import {unitCover} from '../attention-context-units.mjs';
import {settings,directory,fileFor,cache,digest,writeZip,readZip,atomic,freeze,studyId} from './common.mjs';

function developmentEvidence(item) {
    const spans=item.questions.flatMap(q=>(q.references??[q.ranges]).flat());
    return ranges=>ranges.some(([a,b])=>spans.some(([s,e])=>{
        const l=Math.max(a,s),r=Math.min(b,e);
        return r>l && /\S/u.test(item.source.source.slice(l,r));
    }));
}

export function describe(item,api,tokenizer,replays,fold) {
    const {doc}=item, views=[], lookup=new Map(), coversByView=new Map();
    const docs=settings.controlSizes.map(maxPassageSize=>({...doc,maxPassageSize}));
    const labels=fold==='development'?developmentEvidence(item):null;
    function addView(v) {
        const raw=sourceSpans(v), key=JSON.stringify([raw,v.text]);
        if(!lookup.has(key)){
            lookup.set(key,views.length);
            views.push({text:v.text,citations:v.citations,tokens:tokenizer.countTokens(v.text)});
        }
        return lookup.get(key);
    }
    const anchors=[];
    for(const [i,core] of doc.chunks.entries()) {
        if(core.layout!=='semantic')continue;
        const indices=docs.map(d=>addView(api.getChunkPassage(d,i,{countTokens:tokenizer.countTokens})));
        const [small,,wide]=indices.map(id=>views[id]);
        for(const [v,ref] of [[small,replays[0]],[wide,replays[1]]]) {
            if(!ref)continue;
            const expected=ref.views[ref.indices.get(item.source.id)[i]];
            assert.equal(v.text,expected.text);assert.deepEqual(sourceSpans(v),expected.raw);
        }
        const coreTokens=tokenizer.countTokens(core.text);
        const range=locateCore(wide,core);
        let reason=coreTokens>=settings.outputBudget?'core-full':null;
        let units=[];
        if(!reason) {
            if(!coversByView.has(indices[2]))coversByView.set(indices[2],unitCover(doc,wide).units);
            units=coversByView.get(indices[2]).filter(u=>u.end<=range.start||u.start>=range.end)
                .map(({start,end,type})=>({start,end,type}));
            // Unaccounted non-whitespace can be a partial parser unit. Preserve it
            // via the ordinary window fallback instead of discarding it as a gap.
            const all=[...units,range].sort((a,b)=>a.start-b.start);
            let at=0;
            for(const u of all){
                assert.ok(at<=u.start);
                if(/\S/u.test(wide.text.slice(at,u.start)))reason='uncovered-text';
                at=u.end;
            }
            if(/\S/u.test(wide.text.slice(at)))reason='uncovered-text';
            if(!units.length && !reason)reason='no-context';
            if(reason)units=[];
        }
        if(labels)for(const u of units)u.evidence=labels(item.canonical(sourceSpans(sliceView(wide,u.start,u.end))));
        assert.ok(covers(sourceSpans(wide),sourceSpans(core)));
        anchors.push({i,views:indices,range,units,coreTokens,reason});
    }
    return {studyId,source:item.source.id,domain:item.spec.domain,views,anchors};
}

export async function portable(item,fold,i) {
    const {index,...doc}=item.doc;
    const keys=index.embeddings.map(([key])=>key), rows=index.embeddings.map(([,v])=>v);
    const questions=item.questions.map(({vector,...q})=>{rows.push(vector);return q;});
    const flat=new Float32Array(rows.length*1536);
    rows.forEach((v,j)=>{assert.equal(v.length,1536);flat.set(v,j*1536);});
    const bytes=Buffer.from(flat.buffer);
    await atomic(fileFor(fold,'vectors',i,'f32'),bytes);
    await writeZip(fileFor(fold,'documents',i),{doc,keys,questions,vectorHash:digest(bytes)});
}

async function make(fold) {
    assert.ok(settings.folds.includes(fold));
    const ctx=await context(),tokenizer=openTokenizer(),items=await sourceItems(fold);
    const manifest={studyId,runtime:ctx.stamp,fold,sources:items.map(i=>i.source.id)};
    await freeze(join(directory,fold,'manifest.json'),manifest);
    const bank=await readOnlyBank(fold,tokenizer);
    const replays=await Promise.all(['semantic512-t015-read512','semantic512-t015'].map(async name=>{
        const file=join(cache,'semantic-merge-only',fold,name+'.json.gz');
        try{
            const data=await readZip(file),run=data.runs.find(r=>r.scope===fold);
            return {indices:new Map(run.windows.map(w=>[w.source,w.views])),views:run.views,geometry:data.geometry};
        }catch(e){if(e.code!=='ENOENT')throw e;return null;}
    }));
    try {
        for(const [i,seed] of items.entries()) {
            const target=fileFor(fold,'geometry',i);
            try{await stat(target);continue;}catch(e){if(e.code!=='ENOENT')throw e;}
            const item=await buildSource(ctx,seed,bank,tokenizer);
            for(const old of replays)if(old)assert.deepEqual(item.geometry.cores,old.geometry[i].cores);
            const row=describe(item,ctx.api,tokenizer,replays,fold);
            await portable(item,fold,i);
            await writeZip(target,row);
            if((i+1)%10===0)console.log(fold,'geometry',i+1,'/',items.length);
        }
        await freeze(join(directory,fold,'geometry-complete.json'),{studyId,sources:items.length});
        console.log(fold,'geometry complete',items.length);
    }finally{tokenizer.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
    for(const fold of process.argv.slice(2))await make(fold);
