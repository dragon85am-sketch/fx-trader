import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { HistoryIntake } from './history-intake.mjs';

const marker = 'FX-TRADE-HISTORY-INTAKE-LOCK-V2\n';
const tick = (n=0) => ({symbol:'BTCUSD',price:50000+n,timestamp:1795000000000+n});
const url = new URL('./history-intake.mjs', import.meta.url).href;
const lock = dir=>path.join(dir,'sqlite-intake.lock');
const journal = dir=>path.join(dir,'sqlite-intake.ndjson');

function workspace(t) {
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'fx-history-v20-'));
  t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  return d;
}

function launch(t,dir,{append=false,env=process.env}={}) {
  const js=`import { HistoryIntake } from ${JSON.stringify(url)};
  try { const h=new HistoryIntake({dir:${JSON.stringify(dir)}});
        ${append?'h.append('+JSON.stringify(tick(1))+');':''}
        console.log('READY');setInterval(()=>{},1000);
  } catch(e){console.log('FAIL '+e.message);process.exit(7);}`;
  const child=spawn(process.execPath,['--input-type=module','-e',js],{stdio:['ignore','pipe','pipe'],env});
  let buf='';
  const exited=once(child,'exit');
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}});
  const ready=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('child startup timeout')),5000);
    child.once('error',e=>{clearTimeout(timer);reject(e);});
    child.stdout.on('data',d=>{
      buf+=d.toString();
      if(buf.includes('\n')){clearTimeout(timer);resolve(buf.trim().split('\n')[0]);}
    });
    child.once('exit',()=>{clearTimeout(timer);if(!buf.includes('\n'))reject(Error('worker exited early: '+buf));});
  });
  return {child,ready,exited};
}

function sqliteFixture(t,d) {
  const db=new DatabaseSync(path.join(d,'test-only.sqlite'));
  t.after(()=>db.close());
  db.exec('CREATE TABLE seen(source TEXT, seq INTEGER, PRIMARY KEY(source,seq)); CREATE TABLE counts(n INTEGER); INSERT INTO counts VALUES(0);');
  const insert=db.prepare('INSERT OR IGNORE INTO seen VALUES(?,?)');
  const update=db.prepare('UPDATE counts SET n=n+1');
  return {
    bridge:{async ticks(batch){db.exec('BEGIN');try{for(const r of batch)if(insert.run(r.source,r.seq).changes)update.run();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}},
    count:()=>db.prepare('SELECT n FROM counts').get().n
  };
}

test('fresh start and graceful close: inode remains, kernel lock releases',t=>{
  const dir=workspace(t);const h=new HistoryIntake({dir});
  const inode=fs.statSync(lock(dir)).ino;
  assert.equal(fs.readFileSync(lock(dir),'utf8'),marker);
  h.close();h.close();
  assert.throws(()=>h.append(tick()),/closed/);
  const a=new HistoryIntake({dir});assert.equal(fs.statSync(lock(dir)).ino,inode);a.close();
});

test('same process, separate lock handles: second writer is rejected',t=>{
  const dir=workspace(t);const h=new HistoryIntake({dir});
  try { assert.throws(()=>new HistoryIntake({dir}),/lock busy/);h.append(tick()); }
  finally {h.close();}
});

test('SIGKILL: acknowledged journal survives and new owner can replay, without duplicate commits',async t=>{
  const dir=workspace(t);const worker=launch(t,dir,{append:true});
  assert.equal(await worker.ready,'READY');
  assert.throws(()=>new HistoryIntake({dir}),/lock busy/);
  worker.child.kill('SIGKILL');assert.equal((await worker.exited)[1],'SIGKILL');
  assert.ok(fs.statSync(journal(dir)).size>0);
  const h=new HistoryIntake({dir});const f=sqliteFixture(t,dir);
  try{
    assert.deepEqual(await h.replay(f.bridge),{read:1});
    assert.deepEqual(await h.replay(f.bridge),{read:1});assert.equal(f.count(),1);
    assert.equal(h.checkpoint(),true);assert.equal(fs.statSync(journal(dir)).size,0);
    h.close();
    const restarted=new HistoryIntake({dir});
    try {assert.deepEqual(await restarted.replay(f.bridge),{read:0});assert.equal(f.count(),1);}
    finally{restarted.close();}
  }finally{h.close();}
});

test('parallel cold start: precisely one writer acquires permanent marker',async t=>{
  const dir=workspace(t);
  const a=launch(t,dir),b=launch(t,dir);
  const outcomes=await Promise.all([a.ready,b.ready]);
  assert.equal(outcomes.filter(s=>s==='READY').length,1);
  assert.equal(outcomes.filter(s=>s.includes('lock busy')).length,1);
  assert.equal(fs.readFileSync(lock(dir),'utf8'),marker);
});

test('old empty legacy lock fails closed without touching lock or journal',t=>{
  const dir=workspace(t);fs.writeFileSync(lock(dir),'');fs.writeFileSync(journal(dir),'legacy-data\n');
  assert.throws(()=>new HistoryIntake({dir}),/Unknown or legacy/);
  assert.equal(fs.statSync(lock(dir)).size,0);
  assert.equal(fs.readFileSync(journal(dir),'utf8'),'legacy-data\n');
});

test('unknown nonempty lock fails closed and remains intact',t=>{
  const dir=workspace(t);fs.writeFileSync(lock(dir),'unrecognized-owner\n');
  assert.throws(()=>new HistoryIntake({dir}),/Unknown or legacy/);
  assert.equal(fs.readFileSync(lock(dir),'utf8'),'unrecognized-owner\n');
  assert.equal(fs.existsSync(journal(dir)),false);
});

test('symlink lock is refused without accessing target as lock',t=>{
  const dir=workspace(t);const target=path.join(dir,'target');fs.writeFileSync(target,marker);
  fs.symlinkSync(target,lock(dir));
  assert.throws(()=>new HistoryIntake({dir}),/ELOOP/);
  assert.equal(fs.readFileSync(target,'utf8'),marker);
  assert.equal(fs.existsSync(journal(dir)),false);
});

test('missing flock is a hard failure: no journal created',t=>{
  const dir=workspace(t);const js=`import {HistoryIntake} from ${JSON.stringify(url)};new HistoryIntake({dir:${JSON.stringify(dir)}})`;
  const r=spawnSync(process.execPath,['--input-type=module','-e',js],{env:{...process.env,PATH:'/nonexistent-fx-test'},encoding:'utf8',timeout:5000});
  assert.notEqual(r.status,0);assert.match(r.stderr,/flock unavailable/);
  assert.equal(fs.existsSync(journal(dir)),false);
});

test('journal cap constructor failure releases kernel lock',t=>{
  const dir=workspace(t);fs.writeFileSync(journal(dir),'unchanged');
  assert.throws(()=>new HistoryIntake({dir,maxBytes:1}),/cap exceeded/);
  const a=new HistoryIntake({dir,maxBytes:100});a.close();
  assert.equal(fs.readFileSync(journal(dir),'utf8'),'unchanged');
});

test('incomplete tail fails closed, no silent truncation',async t=>{
  const dir=workspace(t);const h=new HistoryIntake({dir});
  try{
    h.append(tick());
    fs.appendFileSync(journal(dir),'{"partial":');
    const before=fs.readFileSync(journal(dir));
    let called=false;
    await assert.rejects(h.replay({async ticks(){called=true;}}),/Incomplete SQLite intake journal tail/);
    assert.equal(called,false);assert.deepEqual(fs.readFileSync(journal(dir)),before);
  }finally{h.close();}
});

test('rotated journal is preserved on failed commit, then recovered by next owner',async t=>{
  const dir=workspace(t);
  let h=new HistoryIntake({dir});h.append(tick());h.close();
  const segment=path.join(dir,'sqlite-intake.segment-'+ 'a'.repeat(32)+'.ndjson');
  fs.renameSync(journal(dir),segment);fs.writeFileSync(journal(dir),'');
  h=new HistoryIntake({dir});
  try{await assert.rejects(h.replay({async ticks(){throw Error('SQL fixture failure');}}),/SQL fixture failure/);assert.ok(fs.existsSync(segment));}
  finally{h.close();}
  h=new HistoryIntake({dir});const f=sqliteFixture(t,dir);
  try{assert.deepEqual(await h.replay(f.bridge),{read:1});assert.equal(f.count(),1);assert.equal(fs.existsSync(segment),false);}
  finally{h.close();}
});
