import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

// Execute the actual add/update write boundaries with an isolated Firestore transport.
async function boundary() {
  const mocks: Record<string, string> = {
    'firebase/firestore': `
      export const doc=(db,...parts)=>parts.join('/'); export const collection=doc;
      export const query=(ref,...args)=>ref; export const where=()=>null; export const limit=()=>null;
      export const orderBy=()=>null; export const startAfter=()=>null; export const serverTimestamp=()=> 'now';export const increment=n=>n;
      export const getDoc=async ref=>globalThis.locationFixture.snapshot(ref);
      export const getDocFromServer=async ref=>{globalThis.locationFixture.serverReads.push(ref);if(globalThis.locationFixture.offline)throw Error('offline');return globalThis.locationFixture.snapshot(ref)};
      export const getDocs=async()=>({docs:[]});export const getDocsFromServer=async ref=>{if(globalThis.locationFixture.offline)throw Error('offline');return {docs:(globalThis.locationFixture.under?.(ref)||[]).map(id=>({ref:ref+'/'+id}))}};
      export const updateDoc=async(ref,data)=>globalThis.locationFixture.writes.push({ref,data});
      export const addDoc=async(ref,data)=>{if(ref==='lucrari')globalThis.locationFixture.writes.push({ref,data});return {id:'new'}};
      export const deleteDoc=()=>{};export const getCountFromServer=()=>{};export const writeBatch=()=>{const refs=[];return {delete:ref=>refs.push(ref),commit:async()=>{if(globalThis.locationFixture.refused)throw Error('refused');globalThis.locationFixture.deleted.push(refs)}}};
      export const runTransaction=async(db,run)=>run({get:async()=>({exists:()=>true,data:()=>({numarRaport:globalThis.locationFixture.number})}),update:(ref,data)=>{globalThis.locationFixture.number=data.numarRaport},set:()=>{}});`,
    './firebase': `export const db={};`,
    '@/lib/installations/client': `export const installationApi=id=>'/installation/'+id;export const installationRequest=async(path,body)=>{if(globalThis.locationFixture.refused)throw Error('Nu aveți dreptul');globalThis.locationFixture.server.push([path,body])};`,
    '@/lib/crm/technician-client': `export const technicianCrmCommand=()=>{};`,
    '@/lib/utils/work-modifications-tracker': `export const trackLucrareUpdate=()=>{};export const getLucrareTitle=()=>'';`,
    '@/lib/client-contacts': `export const deriveLegacyPrimaryClientContact=()=>{};export const ensureClientContactIds=x=>x;`,
  }
  const result = await build({ entryPoints:['lib/firebase/firestore.ts'],bundle:true,write:false,platform:'node',format:'cjs',plugins:[{name:'isolated-transport',setup(b){
    b.onResolve({filter:/.*/},args=>mocks[args.path]?{path:args.path,namespace:'mock'}:args.kind==='dynamic-import'?{path:args.path,external:true}:undefined)
    b.onLoad({filter:/.*/,namespace:'mock'},args=>({contents:mocks[args.path],loader:'js'}))
  }}] })
  const module = { exports: {} as any }; new Function('module','exports','require',result.outputFiles[0].text)(module,module.exports,require)
  return module.exports
}

test('actual Firebase creation/edit boundaries reject legacy names before writing and allow unrelated updates', async () => {
  const api = await boundary()
  const client={id:'client',nume:'Monsanto',locatii:[{id:'loc-id',nume:'Cladire Admin',echipamente:[{id:'eq'}]}]}
  const legacy={clientId:'client',client:'Monsanto',locationId:'Cladire Admin',locatie:'Cladire Admin',tipLucrare:'Revizie',equipmentIds:['eq']}
  const state:any={writes:[],serverReads:[],offline:false,snapshot:(ref:string)=>({id:ref.split('/').pop(),exists:()=>true,data:()=>ref.startsWith('clienti/')?client:legacy})}
  ;(globalThis as any).locationFixture=state
  await assert.rejects(api.addLucrare({...legacy}), /Locația/)
  assert.equal(state.writes.length,0)
  await assert.rejects(api.updateLucrare('work',{locationId:'Cladire Admin'}), /Locația/)
  assert.equal(state.writes.length,0)
  await api.updateLucrare('work',{notificationRead:true},undefined,undefined,true)
  assert.equal(state.writes.length,1)
  assert.deepEqual(state.writes.pop().data,{notificationRead:true})
  await api.updateLucrare('work',{locationId:'loc-id'})
  assert.equal(state.writes.pop().data.locationId,'loc-id')
  state.offline=true
  await assert.rejects(api.addLucrare({...legacy,locationId:'loc-id'}),/offline/)
  assert.equal(state.writes.length,0)
  assert.ok(state.serverReads.includes('clienti/client'))
  delete (globalThis as any).locationFixture
})

test('un tichet refuzat nu consumă un număr; cel salvat îl primește pe următorul', async () => {
  const api = await boundary()
  const client={id:'client',nume:'Monsanto',locatii:[{id:'loc-id',nume:'Cladire Admin',echipamente:[{id:'eq'}]}]}
  const work={clientId:'client',client:'Monsanto',locationId:'loc-id',locatie:'Cladire Admin',tipLucrare:'Revizie',equipmentIds:['eq']}
  const state:any={writes:[],serverReads:[],offline:false,number:2670,snapshot:(ref:string)=>({id:ref.split('/').pop(),exists:()=>true,data:()=>ref.startsWith('clienti/')?client:{}})}
  ;(globalThis as any).locationFixture=state
  await assert.rejects(api.addLucrare({...work,locationId:'necunoscut',locatie:'Necunoscut'},{numbered:true}), /Locația/)
  await assert.rejects(api.addLucrare({...work,equipmentIds:[]},{numbered:true}))
  assert.deepEqual([state.number,state.writes.length],[2670,0])
  const saved=await api.addLucrare({...work},{numbered:true})
  assert.deepEqual([saved.nrLucrare,state.writes.pop().data.nrLucrare,state.number],['#002670','#002670',2671])
  // Tichetele fără număr cerut (programate din contract) rămân fără, ca înainte.
  assert.equal((await api.addLucrare({...work})).nrLucrare,undefined)
  assert.equal(state.number,2671)
  delete (globalThis as any).locationFixture
})

test('un tichet se șterge cu fișele lui, toate odată; o instalare se șterge numai prin server', async () => {
  const api = await boundary()
  const works:any={revizie:{tipLucrare:'Revizie'},simplu:{tipLucrare:'Predare'},instalare:{tipLucrare:'Instalare',installation:{schemaVersion:1}}}
  const state:any={writes:[],serverReads:[],deleted:[],server:[],offline:false,refused:false,
    under:(ref:string)=>ref==='lucrari/revizie/revisions'?['eq1','eq2']:[],
    snapshot:(ref:string)=>{const id=ref.split('/').pop()!;return {id,exists:()=>!!works[id],data:()=>works[id]}}}
  ;(globalThis as any).locationFixture=state
  await api.deleteLucrare('revizie')
  await api.deleteLucrare('simplu')
  assert.deepEqual(state.deleted.splice(0),[['lucrari/revizie/revisions/eq1','lucrari/revizie/revisions/eq2','lucrari/revizie'],['lucrari/simplu']])
  assert.deepEqual(state.server,[])
  await api.deleteLucrare('instalare')
  assert.deepEqual(state.server.splice(0),[['/installation/instalare',{action:'delete'}]])
  assert.deepEqual(state.deleted,[])
  // Fișele necitite sau un refuz lasă tichetul întreg, iar cauza ajunge la cine a apăsat.
  state.offline=true
  await assert.rejects(api.deleteLucrare('revizie'),/offline/)
  state.offline=false; state.refused=true
  await assert.rejects(api.deleteLucrare('revizie'),/refused/)
  await assert.rejects(api.deleteLucrare('instalare'),/Nu aveți dreptul/)
  assert.deepEqual([state.deleted,state.server],[[],[]])
  // Jurnalul se scrie după ștergere, fără să fie așteptat.
  await new Promise(done=>setTimeout(done,20))
  delete (globalThis as any).locationFixture
})
