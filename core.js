export function speedValue(value) {
  const n=Number(value);
  if (!Number.isFinite(n)||n<0.5||n>6||Math.abs(n*10-Math.round(n*10))>1e-7) throw Error('Speed must be 0.5–6.0 km/h in steps of 0.1.');
  return n;
}
export function command(key,value) {return new Uint8Array([247,162,key,value,(162+key+value)&255,253]);}
export function parseStatus(bytes) {
  if(bytes.length<17||bytes[0]!==248||bytes[1]!==162||bytes.at(-1)!==253) return null;
  if((bytes.slice(1,-2).reduce((a,b)=>a+b,0)&255)!==bytes.at(-2)) return null;
  const u24=i=>bytes[i]*65536+bytes[i+1]*256+bytes[i+2];
  return {speed:bytes[3]/10,mode:bytes[4],seconds:u24(5),distance:u24(8)/100,steps:u24(11)};
}
export function makePlan(config) {
  const slow=speedValue(config.slow),fast=speedValue(config.fast);
  const minutes=n=>{n=Number(n);if(!Number.isFinite(n)||n<0.1||n>60)throw Error('Each interval must be 0.1–60 minutes.');return n*60000;};
  const slowMs=minutes(config.slowMinutes),fastMs=minutes(config.fastMinutes),rounds=Number(config.rounds);
  if(!Number.isInteger(rounds)||rounds<1||rounds>30)throw Error('Choose 1–30 rounds.');
  return Array.from({length:rounds},(_,i)=>[{name:'Easy walk',speed:slow,ms:slowMs,round:i+1},{name:'Brisk walk',speed:fast,ms:fastMs,round:i+1}]).flat();
}
export class Timeline {
  constructor(plan){this.plan=plan;this.index=0;this.remaining=plan[0].ms;this.state='ready';}
  start(now){this.state='running';this.deadline=now+this.remaining;this.last=now;}
  pause(now){this.remaining=Math.max(0,this.deadline-now);this.state='paused';}
  tick(now){
    if(this.state!=='running')return 'idle';
    if(now-this.last>5000){this.pause(this.last);return 'late';}
    this.last=now;this.remaining=Math.max(0,this.deadline-now);
    if(this.remaining>0)return 'idle';
    if(++this.index>=this.plan.length){this.state='complete';return 'complete';}
    this.remaining=this.plan[this.index].ms;this.deadline=now+this.remaining;return 'next';
  }
  get stage(){return this.plan[this.index];}
}
// Invalidating queued commands prevents an old start/speed from following Stop.
export class CommandQueue {
  constructor(write,delay=700){this.write=write;this.delay=delay;this.tail=Promise.resolve();this.generation=0;this.last=0;this.pending=0;}
  invalidate(){this.generation++;}
  send(bytes){
    const generation=this.generation;this.pending++;
    const job=this.tail.catch(()=>{}).then(async()=>{
      await new Promise(r=>setTimeout(r,Math.max(0,this.delay-(Date.now()-this.last))));
      if(generation!==this.generation)throw Error('Command cancelled.');
      this.last=Date.now();await this.write(bytes);
    }).finally(()=>this.pending--);
    this.tail=job;return job;
  }
}
