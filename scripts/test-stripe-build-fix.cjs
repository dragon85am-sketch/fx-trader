const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const path = require('node:path');
const root = path.resolve(process.argv[2] || '.');
const files = [
  'app/api/admin/payouts/[id]/pay/route.ts',
  'app/api/admin/payouts/[id]/route.ts',
  ...['balance','checkout','connect/onboard','connect','connect/status','payout','portal'].map(x => `app/api/stripe/${x}/route.ts`),
  'app/dashboard/admin/page.tsx',
  'app/api/stripe/webhook/route.ts',
];
const denied = { status: 401 };
function load(file, env = {}, authorized = false) {
  const code = fs.readFileSync(path.join(root,file),'utf8');
  const result = ts.transpileModule(code,{fileName:file,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,esModuleInterop:true,jsx:ts.JsxEmit.ReactJSX}});
  assert.equal((result.diagnostics || []).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,file+' transpile');
  let constructors=0, calls=0;
  class MockStripe {
    constructor(key) { constructors++; if (!key) throw Error('Neither apiKey nor config.authenticator provided'); assert.equal(key,'mock-only'); }
    balance={retrieve:async()=>{calls++;return {available:[{amount:123,currency:'eur'}],pending:[]};}};
  }
  const auth = async()=>authorized?{ok:true,user:{userId:'mock-user'}}:{ok:false,response:denied};
  const module={exports:{}};
  vm.runInNewContext(result.outputText,{module,exports:module.exports,process:{env},console:{log(){},error(){}},require(name){
    if(name==='stripe') return MockStripe;
    if(name==='@/lib/auth')return {requireAdmin:auth,requireAuth:auth};
    if(name==='next/server')return {NextResponse:{json:(body,options)=>({body,status:options?.status||200})}};
    if(name==='next/navigation')return {redirect(){throw Error('MOCK_REDIRECT');}};
    if(name==='react/jsx-runtime'||name.startsWith('@/'))return {};
    throw Error('Unexpected dependency '+name);
  }},{filename:file});
  return {exports:module.exports,counts:()=>[constructors,calls]};
}
(async()=>{
 for(const file of files){
   const m=load(file); assert.deepEqual(m.counts(),[0,0],file+' imported without key');
   if(file.includes('/webhook/'))continue;
   if(file.endsWith('page.tsx')) await assert.rejects(m.exports.default(),/MOCK_REDIRECT/);
   else for(const method of ['GET','POST','PATCH'])if(m.exports[method]) assert.equal(await m.exports[method]({}, {params:Promise.resolve({id:'mock'})}),denied,file+' unauthorized');
   assert.deepEqual(m.counts(),[0,0],file+' unauthorized no Stripe');
 }
 const missing=load('app/api/stripe/balance/route.ts',{},true);
 assert.equal((await missing.exports.GET()).status,500);assert.deepEqual(missing.counts(),[0,0]);
 const good=load('app/api/stripe/balance/route.ts',{STRIPE_SECRET_KEY:'mock-only'},true);
 assert.deepEqual(good.counts(),[0,0]);assert.equal((await good.exports.GET()).body.available[0].amount,123);assert.deepEqual(good.counts(),[1,1]);
 console.log('PASS: 11 module imports without key, 10 denied requests, missing-key 500, mock balance runtime initialization');
})().catch(err=>{console.error(err);process.exitCode=1;});
