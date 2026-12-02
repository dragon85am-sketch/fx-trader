export const SYMBOLS = 'AUDCAD AUDCHF AUDJPY AUDNZD AUDUSD BTCUSD EURAUD EURCAD EURCHF EURGBP EURJPY EURNZD EURPLN EURUSD GBPAUD GBPCAD GBPCHF GBPNZD GBPUSD NZDUSD US100 US30 USDCAD USDCHF USDJPY USDPLN WTIUSD XAGUSD XAUUSD'.split(' ');
export const FRAMES = [['1min',60000],['5min',300000],['15min',900000],['30min',1800000],['1h',3600000],['4h',14400000],['1day',86400000]] as const;
const clock = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
export function session(symbol:string, at:number): string {
 if(symbol==='BTCUSD') return 'SQL_MISSING';
 const p=clock.formatToParts(new Date(at)); const get=(k:string)=>p.find(x=>x.type===k)?.value;
 const d=get('weekday'), m=Number(get('hour'))*60+Number(get('minute'));
 const futures=['XAUUSD','XAGUSD','US100','US30','WTIUSD'].includes(symbol);
 return d==='Sat'||(d==='Fri'&&m>=1020)||(d==='Sun'&&m<(futures?1080:1020))||(futures&&['Mon','Tue','Wed','Thu'].includes(d??'')&&m>=1020&&m<1080)?'POTENTIAL_SESSION_CLOSED':'SESSION_UNKNOWN';
}
export function verify(symbol:string, duration:number, from:number, to:number, now:number, present:Set<number>, grace=600000){
 const counts:Record<string,number>={SQL_PRESENT:0,SQL_MISSING:0,POTENTIAL_SESSION_CLOSED:0,SESSION_UNKNOWN:0,PENDING_GRACE:0};
 const gaps:{bucket:string,status:string}[]=[];
 for(let t=Math.ceil(from/duration)*duration;t<to;t+=duration){
 let status:string;
 if(t+duration+grace>now) status='PENDING_GRACE';
 else if(present.has(t)) status='SQL_PRESENT';
 else if(symbol==='BTCUSD') status='SQL_MISSING';
 else {status='POTENTIAL_SESSION_CLOSED'; for(let u=t;u<t+duration;u+=60000){if(session(symbol,u)!=='POTENTIAL_SESSION_CLOSED'){status='SESSION_UNKNOWN';break;}}}
 counts[status]++; if(status!=='SQL_PRESENT'&&status!=='PENDING_GRACE') gaps.push({bucket:new Date(t).toISOString(),status});
 }
 return {counts,gaps};
}
