import assert from 'node:assert/strict';
import {readFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {get_encoding} from 'tiktoken';
import {alignWhitespace,covers,sliceView,sourceSpans} from '../../src/citations.js';
import {openTokenizer} from '../encoder.mjs';
import {context} from '../attention-context-common.mjs';
import {sourceItems,vectorRow} from '../attention-context-data.mjs';
import {canonicalMapper,sourceOptions} from '../bounded-source.mjs';
import {embedWindows} from '../window-baseline-embeddings.mjs';
import {prepareSearch,evaluate} from '../window-baseline-search.mjs';
import {cache,directory,settings,studyId,readZip,writeZip,digest,fileFor} from './common.mjs';
import {pack} from './pack.mjs';

const plain=settings.controlSizes.map(n=>'plain'+n);
const families=['raw','learned'];
function recipes(selection) {
    const rules=Object.fromEntries(plain.map((name,index)=>[name,{index}]));
    for(const [column,family] of families.entries()) {
        const thresholds=selection?[selection.families[family].threshold]:settings[family+'Thresholds'];
        for(const threshold of thresholds)rules[family+'-'+threshold]={family,column,threshold};
    }
    return rules;
}
async function waitJSON(path) {
    for(;;)try{return JSON.parse(await readFile(path,'utf8'));}
    catch(e){if(e.code!=='ENOENT')throw e;await sleep(3500);}
}
async function restore(ctx,seed,fold,i,count) {
    const {source}=seed,portable=await readZip(fileFor(fold,'documents',i));
    const bytes=await readFile(fileFor(fold,'vectors',i,'f32'));
    assert.equal(digest(bytes),portable.vectorHash);
    assert.equal(bytes.length,(portable.keys.length+portable.questions.length)*1536*4);
    const doc={...portable.doc,index:{embeddings:portable.keys.map((key,j)=>[key,vectorRow(bytes,j)])}};
    const questions=portable.questions.map((q,j)=>({...q,vector:vectorRow(bytes,portable.keys.length+j)}));
    let mapping;
    if(source.format==='html'){
        const {parseTextTree}=await import(pathToFileURL(join(ctx.runtime,'src/sentences.js')));
        mapping=alignWhitespace((await parseTextTree(source.raw,{inputFormat:'html'},true)).view,source.source).citations;
    }else mapping=(await sourceOptions(source,seed.headings,count)).mapping;
    return {...seed,doc,questions,canonical:canonicalMapper(mapping)};
}

function build(item,geom,scored,rules,count,trialCount) {
    const inputs=new Map(),arms={},stats={},seen={},own=new Map(item.doc.index.embeddings),examples=[];
    for(const name of Object.keys(rules)){
        arms[name]=[];seen[name]=new Set();
        stats[name]={anchors:0,eligible:0,keepAll:0,dropAll:0,partial:0,candidates:0,admitted:0,kept:0,
            outsideSmall:0,tokens:0,wideTokens:0,eligibleTokens:0,eligibleWide:0,indexTokens:0,windows:0,reasons:{}};
    }
    for(const [j,a] of geom.anchors.entries()) {
        const core=item.doc.chunks[a.i], [small,,wide]=a.views.map(id=>geom.views[id]);
        const reason=a.reason??scored?.fallback[j], local=new Map();
        if(scored && !reason)for(const [column,family] of families.entries()) {
            const choices=Object.values(rules).filter(r=>r.family===family).map(r=>r.threshold);
            if(choices.length)local.set(family,pack(wide,core,a,scored.scores[j].map(p=>p[column]),choices,
                settings.outputBudget,trialCount));
        }
        const smallSpans=sourceSpans(small);
        for(const [name,r] of Object.entries(rules)) {
            const s=stats[name];
            const pick=local.get(r.family)?.get(r.threshold);
            const v=r.index!==undefined?geom.views[a.views[r.index]]:pick?.view??small;
            const tokens=pick?.tokens??v.tokens??count(v.text), spans=sourceSpans(v);
            s.anchors++;s.tokens+=tokens;s.wideTokens+=wide.tokens;
            if(r.family) {
                if(reason)s.reasons[reason]=(s.reasons[reason]??0)+1;
                else {
                    assert.ok(pick);s.eligible++;
                    s.candidates+=a.units.length;s.admitted+=pick.admitted;s.kept+=pick.kept.size;
                    s[pick.kept.size===0?'dropAll':pick.kept.size===a.units.length?'keepAll':'partial']++;
                    if(!covers(smallSpans,spans))s.outsideSmall++;
                    s.eligibleTokens+=tokens;s.eligibleWide+=wide.tokens;
                    const watch=item.source.id==='story-of-prince-yamato-take'&&a.i===38 ||
                        /2012/i.test(item.source.id)&&a.i===26 || /qmsum/i.test(item.key);
                    if(watch)for(const [k,u] of a.units.entries()){
                        const text=wide.text.slice(u.start,u.end);
                        if(!/prairie.{0,100}(burn|fire)|approv.{0,12}6.{1,2}0.{1,2}0|^good morning[.!]?$/i.test(text.trim()))continue;
                        examples.push({source:item.source.id,anchor:a.i,name,text:text.trim().slice(0,350),score:scored.scores[j][k][r.column],
                            threshold:r.threshold,decision:pick.kept.has(k)?'kept':scored.scores[j][k][r.column]<r.threshold?'below threshold':'capacity',
                            outside:!covers(smallSpans,sourceSpans(sliceView(wide,u.start,u.end))),wideTokens:wide.tokens,coreTokens:a.coreTokens});
                    }
                }
                if(tokens>settings.outputBudget)assert.equal(v.text,core.text);
            }
            const key=JSON.stringify(spans);
            if(seen[name].has(key))continue;
            seen[name].add(key);s.indexTokens+=tokens;s.windows++;
            if(!inputs.has(v.text))inputs.set(v.text,{text:v.text,vector:own.get(v.text),source:item.source.id,chunk:a.i,key:name});
            arms[name].push({text:v.text,citations:v.citations,coreIndex:a.i,tokens,
                embedding:inputs.get(v.text),ranges:item.canonical(spans)});
        }
    }
    return {windows:inputs,arms,stats,examples};
}

async function replay(fold,runs){
    const root=join(cache,'sentence-deletion/a861134f7756095bce9c/all-anchors');
    const old=await readZip(join(root,'results-'+fold+'-'+(fold==='development'?'effects':'final')+'.json.gz'));
    const view=(r,id)=>{const v=r.views[id];return [v.source,v.raw,v.text];};
    for(const run of runs){
        const prior=old.runs.find(r=>r.composition===run.composition);
        assert.equal(run.questions.length,prior.questions.length);
        for(const [i,q] of run.questions.entries()){
            const other=prior.questions[i];assert.equal(q.id,other.id);assert.equal(q.source,other.source);
            for(const mode of ['dense','default']){
                const key='plain512/'+mode,k='unpruned/'+mode;
                assert.deepEqual(q.hits[key].map(id=>view(run,id)),other.hits[k].map(id=>view(prior,id)));
                assert.ok(q.scores[key].every((s,j)=>Math.abs(s-other.scores[k][j])<1e-10));
            }
        }
    }
}

async function run(fold,controls){
    const target=join(directory,fold,controls?'controls.json.gz':'results.json.gz');
    try{await stat(target);console.log(fold,'already evaluated',target);return;}catch(e){if(e.code!=='ENOENT')throw e;}
    const selected=controls||fold==='development'?null:await waitJSON(join(directory,'selection.json'));
    const rules=controls?Object.fromEntries(plain.map((n,index)=>[n,{index}])):recipes(selected);
    const runtime=await context(),tokenizer=openTokenizer(),bpe=get_encoding('cl100k_base');
    const ctx={...runtime,directory,protocol:{...runtime.protocol,arms:Object.keys(rules),windowTokens:settings.candidateBudget,embedding:settings.embedding},
        api:{...runtime.api,getChunkPassage:(doc,i,opts={})=>runtime.api.getChunkPassage(doc,i,{countTokens:tokenizer.countTokens,...opts})}};
    await waitJSON(join(directory,fold,controls?'geometry-complete.json':'scores-complete.json'));
    const seeds=fold==='external'?await readZip(join(directory,fold,'sources.json.gz')):await sourceItems(fold);
    const manifest=await waitJSON(join(directory,fold,'manifest.json'));
    assert.deepEqual(seeds.map(s=>s.source.id),manifest.sources);
    const items=[],geometry=[],examples=[];
    try {
        for(const [i,seed] of seeds.entries()){
            const item=await restore(ctx,seed,fold,i,tokenizer.countTokens);
            const geom=await readZip(fileFor(fold,'geometry',i)),scores=controls?null:await waitJSON(fileFor(fold,'scores',i,'json'));
            assert.equal(geom.source,item.source.id);
            if(scores){assert.equal(scores.source,geom.source);assert.equal(scores.studyId,studyId);}
            item.windows=build(item,geom,scores,rules,tokenizer.countTokens,t=>bpe.encode_ordinary(t).length);
            geometry.push({source:geom.source,domain:geom.domain,stats:item.windows.stats});
            examples.push(...item.windows.examples);items.push(item);
        }
        const embedding=await embedWindows(ctx,items,tokenizer,fold+(controls?'-controls':'-full'));
        for(const item of items)item.search=await prepareSearch(ctx,item,tokenizer.countTokens);
        const runs=await evaluate(ctx,items,fold,tokenizer);
        if(fold!=='external')await replay(fold,runs);
        await writeZip(target,{studyId,fold,rules,embedding:embedding.stats,geometry,examples,runs});
        console.log(fold,'saved',controls?'controls':'all comparisons');
    } finally {tokenizer.close();bpe.free();}
}
const args=process.argv.slice(2);
for(const fold of args.filter(s=>s!=='--controls'))await run(fold,args.includes('--controls'));
