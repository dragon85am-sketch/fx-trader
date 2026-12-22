// FX TRADE History Mirror V2.0 candidate: Linux kernel-owned intake lock.
// Durable intake format and checkpoint protocol unchanged from the deployed baseline.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';

export const HISTORY_INTAKE_LOCK_VERSION = '2.0-linux-flock';
const LOCK_MARKER = Buffer.from('FX-TRADE-HISTORY-INTAKE-LOCK-V2\n');
const LOCK_BUSY_EXIT = 75;

function syncDirectory(dir) {
  const fd = fs.openSync(dir, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

// The permanent marker is installed atomically, already complete. Never unlink
// or replace the live lock inode, even on a normal exit. Old wx-based binaries
// cannot start while it exists. Unknown/legacy files are deliberately refused.
function ensureMarker(lock, dir) {
  try { fs.lstatSync(lock); return; }
  catch (e) { if (e.code !== 'ENOENT') throw e; }

  const temp = path.join(dir, '.sqlite-intake-lock-v2-init-' + crypto.randomUUID());
  let fd;
  let created = false;
  try {
    fd = fs.openSync(temp, 'wx', 0o600);
    created = true;
    const n = fs.writeSync(fd, LOCK_MARKER);
    if (n !== LOCK_MARKER.length) throw Error('Short SQLite lock marker write');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    try { fs.linkSync(temp, lock); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
    syncDirectory(dir);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    // Only the uniquely named staging inode/link created by this invocation.
    // Never unlink the permanent lock path or any journal.
    if (created) { try { fs.unlinkSync(temp); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
  }
}

function verifyInode(fd, lock) {
  const opened = fs.fstatSync(fd);
  const named = fs.lstatSync(lock);
  if (!opened.isFile() || !named.isFile() ||
      opened.dev !== named.dev || opened.ino !== named.ino) {
    throw Error('SQLite intake lock inode changed; stop safely');
  }
  return opened;
}

function acquireLock(lock, dir) {
  if (process.platform !== 'linux') {
    throw Error('History Intake V2 requires Linux and util-linux flock; use Linux/WSL for tests');
  }
  ensureMarker(lock, dir);
  const fd = fs.openSync(lock, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const st = verifyInode(fd, lock);
    const data = Buffer.alloc(LOCK_MARKER.length);
    if (st.size !== data.length || fs.readSync(fd, data, 0, data.length, 0) !== data.length ||
        !data.equals(LOCK_MARKER)) {
      throw Error('Unknown or legacy SQLite intake lock. Verify no writer, then archive manually; refusing automatic recovery');
    }

    // util-linux flock takes the inherited FD 3. Its open file description is
    // shared with this process, so the kernel lock remains held until this
    // process closes its own FD or exits (including SIGKILL/OOM).
    const result = spawnSync('flock', ['-n', '-E', String(LOCK_BUSY_EXIT), '3'], {
      stdio: ['ignore', 'pipe', 'pipe', fd], timeout: 5000
    });
    if (result.error) {
      throw Error('SQLite intake flock unavailable: ' + result.error.message);
    }
    if (result.status === LOCK_BUSY_EXIT) throw Error('SQLite intake lock busy; another writer is active');
    if (result.status !== 0) {
      throw Error('SQLite intake flock failed: ' + (result.stderr?.toString().trim() || result.signal || result.status));
    }
    verifyInode(fd, lock);
    return fd;
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
}

export class HistoryIntake {
  constructor({dir,maxBytes=256*1024*1024,rotateBytes=4*1024*1024}={}) {
    if (!dir || !path.isAbsolute(dir)) throw Error('Absolute intake directory required');
    fs.mkdirSync(dir,{recursive:true});
    this.dir=dir;this.file=path.join(dir,'sqlite-intake.ndjson');
    this.lock=path.join(dir,'sqlite-intake.lock');this.maxBytes=maxBytes;
    this.rotateBytes=rotateBytes;this.source=crypto.randomUUID().replaceAll('-','');this.seq=0;
    this.lockFd=acquireLock(this.lock,dir);
    try {
      this.fd=fs.openSync(this.file,'a+',0o600);
      this.bytes=fs.fstatSync(this.fd).size;
      if(this.bytes>maxBytes)throw Error('SQLite intake journal cap exceeded');
    }catch(e){try{this.close();}catch{}throw e;}
  }
  append(tick){
    if(this.fd===undefined||this.lockFd===undefined)throw Error('SQLite intake is closed');
    const entry={...tick,source:this.source,seq:++this.seq};
    if(!/^[A-Z0-9]{3,20}$/.test(entry.symbol)||!Number.isFinite(entry.price)||entry.price<=0||!Number.isSafeInteger(entry.timestamp)||entry.timestamp<=0)throw Error('Invalid intake tick');
    const line=Buffer.from(JSON.stringify(entry)+'\n');
    if(this.bytes+line.length>this.maxBytes)throw Error('SQLite intake journal cap reached; stop LIVE safely');
    const written=fs.writeSync(this.fd,line,0,line.length);
    if(written!==line.length)throw Error('Short SQLite intake journal write');
    fs.fsyncSync(this.fd);this.bytes+=line.length;return entry;
  }
  segments(){return fs.readdirSync(this.dir).filter(n=>/^sqlite-intake\.segment-[a-f0-9]{32}\.ndjson$/.test(n)).sort().map(n=>path.join(this.dir,n));}
  async replayFile(file,bridge,batchSize){
    const size=fs.statSync(file).size;if(!size)return 0;
    const fd=fs.openSync(file,'r');
    try{const last=Buffer.alloc(1);fs.readSync(fd,last,0,1,size-1);if(last[0]!==10)throw Error(`Incomplete SQLite intake journal tail: ${file}`);}finally{fs.closeSync(fd);}
    const stream=fs.createReadStream(file,{encoding:'utf8'});
    const rl=readline.createInterface({input:stream,crlfDelay:Infinity});
    let batch=[],read=0;
    try{for await(const line of rl){if(!line)throw Error('Empty SQLite intake journal record');const tick=JSON.parse(line);if(typeof tick.source!=='string'||!Number.isSafeInteger(tick.seq)||tick.seq<1)throw Error('Invalid durable tick identity');batch.push(tick);read++;if(batch.length>=batchSize){await bridge.ticks(batch);batch=[];}}if(batch.length)await bridge.ticks(batch);}finally{rl.close();stream.destroy();}
    return read;
  }
  async replay(bridge,{batchSize=250}={}){
    if(this.fd===undefined||this.lockFd===undefined)throw Error('SQLite intake is closed');
    let read=0;
    // Rotated segments are never deleted until all their ticks are committed.
    for(const segment of this.segments()){read+=await this.replayFile(segment,bridge,batchSize);fs.unlinkSync(segment);this.syncDir();}
    read+=await this.replayFile(this.file,bridge,batchSize);
    return {read};
  }
  syncDir(){syncDirectory(this.dir);}
  // Call ONLY after all intake ticks are acknowledged by SQLite and no appends are queued.
  // If interrupted, the segment is replayed idempotently on next startup.
  checkpoint(){
    if(this.fd===undefined||this.lockFd===undefined)throw Error('SQLite intake is closed');
    if(!this.bytes)return false;
    const segment=path.join(this.dir,`sqlite-intake.segment-${crypto.randomUUID().replaceAll('-','')}.ndjson`);
    fs.fsyncSync(this.fd);fs.closeSync(this.fd);this.fd=undefined;
    fs.renameSync(this.file,segment);this.syncDir();
    this.fd=fs.openSync(this.file,'a+',0o600);this.bytes=0;fs.fsyncSync(this.fd);this.syncDir();
    fs.unlinkSync(segment);this.syncDir();return true;
  }
  close(){
    // Idempotent; do not close a stale/reused descriptor and never remove the
    // permanent marker. Kernel release happens even if the process is killed.
    const journalFd=this.fd;
    const lockFd=this.lockFd;
    this.fd=undefined;this.lockFd=undefined;
    try{if(journalFd!==undefined)fs.closeSync(journalFd);}
    finally{if(lockFd!==undefined)fs.closeSync(lockFd);}
  }
}
