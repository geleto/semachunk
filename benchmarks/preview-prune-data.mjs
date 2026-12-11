import assert from 'node:assert/strict';
import {join} from 'node:path';
import {sourceSpans} from '../src/citations.js';
import {prepare} from './attention-context-data.mjs';
import {selectorTokenizer} from './attention-context-runtime/model.mjs';
import {preparePreviews} from './preview-prune-geometry.mjs';
import {readJSON,readGzip,freezeJSON,hash} from './preview-prune-common.mjs';

export async function prepareFold(ctx,fold) {
    const data=await prepare(ctx,fold);
    try {
        assert.deepEqual(await readJSON(join(ctx.directory,'data-'+fold+'.json')),
            await readJSON(join(ctx.parentDirectory,'data-'+fold+'.json')),'Frozen source/core/query data changed');
        const selector=await selectorTokenizer(ctx.protocol);
        const reference=new Map((await readGzip(join(ctx.referenceDirectory,'geometry-'+fold+'.json.gz'))).map(g=>[g.source,g]));
        for(const item of data.items) {
            item.previews=preparePreviews(ctx,item,data.tokenizer,selector);
            const identity=item.previews.map(p=>({text:p.view.text,raw:sourceSpans(p.view),coreIndex:p.coreIndex}));
            const old=reference.get(item.source.id).arms.semantic.map(({text,raw,coreIndex})=>({text,raw,coreIndex}));
            assert.equal(hash(JSON.stringify(identity)),hash(JSON.stringify(old)),'Original preview geometry changed');
        }
        const groups={all:[],...Object.fromEntries(data.items.map(i=>[i.spec.domain,[]]))};
        for(const item of data.items){groups.all.push(...item.previews);groups[item.spec.domain].push(...item.previews);}
        const census=Object.fromEntries(Object.entries(groups).map(([name,ps])=>{
            const reasons={};for(const p of ps)reasons[p.reason??'eligible']=(reasons[p.reason??'eligible']??0)+1;
            const eligible=ps.filter(p=>!p.reason),own=new Map();
            for(const item of data.items)for(const [text,v] of item.doc.index.embeddings)own.set(text,v);
            const units=eligible.flatMap(p=>p.units),missing=[...new Set(units.map(u=>u.text.trim()).filter(t=>!own.has(t)))];
            return [name,{anchors:ps.length,reasons,removableUnits:units.length,
                removableTokens:eligible.reduce((s,p)=>s+p.contextCost,0),
                missingUnitInputs:missing.length,missingUnitTokens:missing.reduce((s,t)=>s+data.tokenizer.countTokens(t),0),
                selectorTokens:{median:quantile(ps.map(p=>p.window.ids.length),.5),p95:quantile(ps.map(p=>p.window.ids.length),.95)}}];
        }));
        await freezeJSON(join(ctx.directory,'census-'+fold+'.json'),census);
        console.log(fold,'preview census',JSON.stringify(census));
        return {...data,selector,census};
    }catch(e){data.tokenizer.close();throw e;}
}
function quantile(xs,q){xs.sort((a,b)=>a-b);return xs[Math.min(xs.length-1,Math.floor(xs.length*q))]??0;}
