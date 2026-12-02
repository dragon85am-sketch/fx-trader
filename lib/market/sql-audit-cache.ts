export function createAuditCache<T>(enabled:boolean, run:()=>Promise<T>, period=900000, clock=Date.now){
 let timer:ReturnType<typeof setTimeout>|undefined, active=false, stopped=false, started=false;
 let lastAttemptAt:number|null=null, lastSuccessAt:number|null=null, errorCode:string|null=null, result:T|null=null;
 async function tick(){
  if(!enabled||active||stopped)return;
  if(timer)clearTimeout(timer);active=true;lastAttemptAt=clock();
  try {result=await run();lastSuccessAt=clock();errorCode=null;}
  catch(e){const code=(e as {code?:unknown})?.code;errorCode=typeof code==='string'&&/^[A-Z0-9_]{1,32}$/.test(code)?code:'AUDIT_FAILED';}
  finally {active=false;if(!stopped)timer=setTimeout(()=>void tick(),period);}
 }
 return {start(){if(started||stopped||!enabled)return;started=true;timer=setTimeout(()=>void tick(),60000);},stop(){stopped=true;if(timer)clearTimeout(timer);},snapshot(){const age=lastSuccessAt===null?null:Math.max(0,clock()-lastSuccessAt);return {version:'5.8.2',enabled,status:!enabled?'DISABLED':active?'RUNNING':errorCode?'SQL_UNAVAILABLE':age===null?'WAITING':age>period*2?'STALE':'SQL_READ_OK',lastAttemptAt,lastSuccessAt,ageMs:age,errorCode,providerCalendarVerified:false,result};},tick};
}
