// Synthetic fixtures only. Run with node from a clean checkout.
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
const load=p=>import(pathToFileURL(resolve(p)))
globalThis.document={getElementById:()=>null,querySelectorAll:()=>[],querySelector:()=>null}
globalThis.localStorage={getItem:()=>null,setItem:()=>{throw Error('unexpected write')},removeItem:()=>{throw Error('unexpected write')}}
const {SAMPLES,sampleRaw}=await load('tests/fixtures/v3/samples.mjs')
const {createLedgerStore}=await load('src/storage/ledger-store.js')
const {createMemoryBackend}=await load('src/storage/backends.js')
const {openLedger}=await load('src/selectors/read-model.js')
const {readExchange,writeExchange}=await load('src/storage/exchange.js')
const {installFixedClock}=await load('src/app/fixed-clock.js')
const sample=id=>SAMPLES.find(s=>s.id===id)
function model(snapshot,id){
 const q=sample(id),restore=installFixedClock(q.today,{frozen:true})
 try{return openLedger(JSON.stringify(snapshot),{supported:6,today:new Date(),market:q.market,reports:q.reports,fundamentals:q.fundamentals}).view}finally{restore()}
}
const check=(name,pass,d={})=>{console.log(pass?'PASS':'FAIL',name,JSON.stringify(d));if(!pass)process.exitCode=1}
async function fresh(id,seed=true){
 const state={raw:sampleRaw(sample(id))},backend=createMemoryBackend()
 const store=createLedgerStore({backend,readLegacy:()=>state.raw})
 const first=await store.open()
 if(seed&&!((await store.commit(first.snapshot,{expected:first.head})).ok))throw Error('seed')
 const current=await store.open()
 return {store,state,backend,current}
}

const setup=async()=>{
 const {state,current,store}=await fresh('normal')
 const file=writeExchange(current.snapshot)
 state.raw=JSON.stringify({...JSON.parse(state.raw),liabilityCny:421})
 const changed=await store.open()
 const merged=await store.commit({...changed.snapshot,liabilityCny:421},{expected:changed.head,mergedLegacy:changed.mark})
 const done=await store.open()
 if(!changed.legacyChanged||!merged.ok||done.legacyChanged)throw Error('unexpected setup')
 return {store,file,current,done}
}
for(const op of ['restore','replace']){
 const {store,file,current,done}=await setup()
 const r=await store[op](op==='restore'?current.head:readExchange(file).snapshot,{expected:done.head})
 const after=await store.open()
 const earlier=after.snapshot.liabilityCny===current.snapshot.liabilityCny
 check('H1/H2: '+op+' pre-merge version',r.ok&&earlier&&after.legacyChanged,{saved:r.ok,earlierBalance:earlier,oldClientChangeVisible:after.legacyChanged})
}
