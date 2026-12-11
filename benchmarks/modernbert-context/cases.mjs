import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {covers,sliceView,sourceSpans} from '../../src/citations.js';
import {openTokenizer} from '../encoder.mjs';
import {directory,fileFor,readZip,atomic} from './common.mjs';
import {pack} from './pack.mjs';

const cases=[
    {fold:'confirmation',source:'qmsum-test-13',anchor:73,match:/^Good morning\.|^We.ve given priority to GCSE resits|^So, at levels 1 and 2,/i},
    {fold:'confirmation',source:'psf-2012',anchor:26,match:/^Approved, 6-0-0\./i},
    {fold:'fresh',source:'story-of-prince-yamato-take',anchor:38,match:/prairie was on fire/i}
];
const selected=JSON.parse(await readFile(join(directory,'selection.json'),'utf8'));
const out=[],tokenizer=openTokenizer();
const requested=new Set(process.argv.slice(2));
const active=requested.size?cases.filter(c=>requested.has(c.fold)):cases;
assert.ok(active.length);
try {
    for(const {fold,source,anchor,match} of active){
        const manifest=JSON.parse(await readFile(join(directory,fold,'manifest.json'),'utf8'));
        const i=manifest.sources.indexOf(source);
        assert.ok(i>=0);
        const data=await readZip(fileFor(fold,'geometry',i)), portable=await readZip(fileFor(fold,'documents',i));
        const scores=JSON.parse(await readFile(fileFor(fold,'scores',i,'json'),'utf8'));
        const j=data.anchors.findIndex(a=>a.i===anchor),a=data.anchors[j],core=portable.doc.chunks[a.i];
        const [small,,wide]=a.views.map(id=>data.views[id]);
        const decisions={};
        for(const [column,family] of ['raw','learned'].entries()){
            const {threshold}=selected.families[family];
            decisions[family]=pack(wide,core,a,scores.scores[j].map(p=>p[column]),[threshold],512,tokenizer.countTokens).get(threshold);
        }
        for(const [u,r] of a.units.entries()){
            const v=sliceView(wide,r.start,r.end);
            if(!match.test(v.text.trim()))continue;
            const alone=pack(wide,core,a,a.units.map((_,k)=>Number(k===u)),[1],512,tokenizer.countTokens).get(1);
            const d={source,anchor,text:v.text,preceding:wide.text.slice(Math.max(0,r.start-150),r.start).trim(),range:sourceSpans(v),
                wideTokens:wide.tokens,coreTokens:a.coreTokens,tokensWithCoreAlone:alone.kept.has(u)?alone.tokens:null,
                outside512:!covers(sourceSpans(small),sourceSpans(v)),families:{}};
            for(const [col,family] of ['raw','learned'].entries()){
                const score=scores.scores[j][u],{threshold}=selected.families[family],p=decisions[family];
                d.families[family]={score:score[col],threshold,
                    decision:p.kept.has(u)?'kept':score[col]<threshold?'below threshold':'capacity',outputTokens:p.tokens};
                if(d.families[family].decision==='capacity')d.families[family].higherScoringKept=[...p.kept]
                    .filter(k=>scores.scores[j][k][col]>=score[col])
                    .map(k=>({text:wide.text.slice(a.units[k].start,a.units[k].end),score:scores.scores[j][k][col]}));
            }
            out.push(d);
        }
    }
    assert.ok(active.every(c=>out.some(x=>x.source===c.source)));
    const suffix=requested.size?'-'+[...requested].sort().join('-'):'';
    await atomic(join(directory,'case-decisions'+suffix+'.json'),JSON.stringify(out,null,2)+'\n');
    console.log('Checked',out.length,'known candidate decisions');
}finally{tokenizer.close();}
