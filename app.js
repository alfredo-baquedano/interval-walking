import {speedValue,command,parseStatus,makePlan,Timeline,CommandQueue} from './core.js';
const $=id=>document.getElementById(id);
let audioContext,lastCountdown='';
function enableCountdownAudio(){
  try{
    audioContext??=new AudioContext();
    audioContext.resume().catch(()=>diagnostic('Countdown audio unavailable. Check browser sound permissions.'));
  }catch{diagnostic('Countdown audio is not supported in this browser.');}
}
function countdownBeep(){
  if(audioContext?.state!=='running')return;
  const tone=audioContext.createOscillator(),volume=audioContext.createGain(),now=audioContext.currentTime;
  tone.frequency.value=740;volume.gain.setValueAtTime(0,now);
  volume.gain.linearRampToValueAtTime(0.12,now+0.015);
  volume.gain.exponentialRampToValueAtTime(0.001,now+0.18);
  tone.connect(volume);volume.connect(audioContext.destination);
  tone.start(now);tone.stop(now+0.2);
  tone.onended=()=>{tone.disconnect();volume.disconnect();};
}
// A separate lightweight timer keeps the warning independent of Bluetooth writes.
// No future tones are queued, so pause/stop cancels the countdown immediately.
setInterval(()=>{
  if(!active||busy||timeline?.state!=='running')return;
  const remaining=timeline.deadline-Date.now();
  if(remaining<=0||remaining>3000)return;
  const next=timeline.plan[timeline.index+1];
  if(next&&next.speed===timeline.stage.speed)return;
  const key=`${epoch}:${timeline.index}:${Math.ceil(remaining/1000)}`;
  if(key!==lastCountdown){lastCountdown=key;countdownBeep();}
},100);
let device,queue,ready=false,demo=false,busy=false,active=false,timeline=null,epoch=0,lastStatus=0,lastTick=Date.now(),target=0,targetSince=0,actual=null,wakeLock;
const message=text=>{$('message').textContent=text;};
const diagnostic=text=>{const box=$('diagnostics');box.textContent=(box.textContent+'\n'+text).split('\n').slice(-30).join('\n');};
const config=()=>Object.fromEntries(new FormData($('plan')));
const format=ms=>{const s=Math.ceil(ms/1000);return `${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`;};
function summary(){try{const p=makePlan(config());$('summary').textContent=`${p.length/2} rounds · ${p.reduce((s,x)=>s+x.ms,0)/60000} minutes · Stops at the end`;localStorage.setItem('walkingpad-plan',JSON.stringify(config()));}catch(e){$('summary').textContent=e.message;}}
try{const saved=JSON.parse(localStorage.getItem('walkingpad-plan'));if(saved)for(const [key,value] of Object.entries(saved)){if($('plan').elements[key])$('plan').elements[key].value=value;}}catch{}
$('plan').addEventListener('input',summary);summary();
function render(){
  $('connect').disabled=ready||busy;$('demo').disabled=ready||busy;
  $('start').disabled=!ready||busy||active;
  $('start').textContent=timeline?.state==='paused'?'Resume intervals':'Start intervals';
  $('pause').disabled=!active||busy;$('stop').disabled=!ready;
  $('manual').disabled=!ready||busy;$('settings').disabled=active||busy||timeline?.state==='paused';
  $('speed').textContent=actual===null?'—':actual.toFixed(1);$('speedType').textContent=demo?'simulated':'reported';
  if(timeline&&timeline.index<timeline.plan.length){
    const s=timeline.stage;$('phase').textContent=timeline.state==='paused'?'PAUSED':s.name.toUpperCase();
    $('stage').textContent=`Round ${s.round} of ${timeline.plan.length/2} · Target ${s.speed.toFixed(1)} km/h`;
    $('timer').textContent=format(timeline.remaining);
    $('progress').value=100*(1-timeline.remaining/s.ms);
  }
}
async function holdScreen(){try{wakeLock=await navigator.wakeLock?.request('screen');}catch{}}
function releaseScreen(){wakeLock?.release().catch(()=>{});wakeLock=null;}
function ingest(status){actual=status.speed;lastStatus=Date.now();render();}
async function connect(){
  if(!navigator.bluetooth){message('Open http://localhost:4317 in Google Chrome or Microsoft Edge. This browser does not provide Bluetooth access.');return;}
  busy=true;lastStatus=0;render();$('diagnostics').textContent='Requesting a Bluetooth device…';
  let connectionFailed=false,received=0;
  try{
    device=await navigator.bluetooth.requestDevice({acceptAllDevices:true,optionalServices:[0xfe00]});
    diagnostic('Selected: '+(device.name||'Unnamed device'));
    device.addEventListener('gattserverdisconnected',()=>{
      epoch++;queue?.invalidate();ready=false;active=false;busy=false;timeline=null;actual=null;releaseScreen();
      $('connection').textContent='Disconnected';$('phase').textContent=connectionFailed?'NOT CONNECTED':'CONNECTION LOST';
      if(!connectionFailed)message('Bluetooth disconnected. The belt may still be moving: use its power switch. Reconnect and start manually when ready.');render();
    });
    const server=await device.gatt.connect();
    diagnostic('Bluetooth connected. Looking for the WalkingPad service…');
    const service=await server.getPrimaryService(0xfe00);
    const write=await service.getCharacteristic(0xfe02);
    const notify=await service.getCharacteristic(0xfe01);
    diagnostic(`Found FE00 / FE01 / FE02. Write: ${write.properties.write}; write without response: ${write.properties.writeWithoutResponse}; notify: ${notify.properties.notify}`);
    queue=new CommandQueue(async bytes=>{
      diagnostic('Sending: '+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join(' '));
      const operation=write.properties.writeWithoutResponse?write.writeValueWithoutResponse(bytes):write.writeValueWithResponse(bytes);
      let timer;
      try{await Promise.race([operation,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('Bluetooth command timed out. Use the power switch if the belt is moving.')),4000))]);}
      finally{clearTimeout(timer);}
    });
    notify.addEventListener('characteristicvaluechanged',event=>{const v=event.target.value;const bytes=new Uint8Array(v.buffer,v.byteOffset,v.byteLength);received++;const status=parseStatus(bytes);diagnostic('Received'+(status?' status: ':': ')+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join(' '));if(status)ingest(status);});
    await notify.startNotifications();
    diagnostic('Notifications enabled. Requesting status (up to three attempts)…');
    for(let attempt=0;attempt<3&&!lastStatus;attempt++){
      await queue.send(command(0,0));
      const until=Date.now()+3000;while(lastStatus===0&&Date.now()<until)await new Promise(r=>setTimeout(r,100));
    }
    if(!lastStatus)throw Error(received?`Received ${received} Bluetooth replies, but could not decode status. Expand Connection details and share the received lines.`:'The pad sent no replies after three status requests. Close other controllers, power the pad off and on, then retry.');
    ready=true;demo=false;$('connection').textContent=device.name||'WalkingPad connected';
    message('Connected. Verify a low steady speed first. Starting a walk also sets the pad’s saved starting speed to your chosen speed.');
  }catch(e){connectionFailed=true;diagnostic(e.name+': '+e.message);device?.gatt?.disconnect();message(`Connection failed: ${e.message}`);}finally{busy=false;render();}
}
$('connect').onclick=connect;
$('demo').onclick=()=>{demo=true;ready=true;actual=0;lastStatus=Date.now();$('connection').textContent='DEMO · No treadmill connected';message('Demo mode: speeds and intervals are simulated. Reload this page to connect your P1.');render();};
async function send(bytes,token){if(token!==epoch)throw Error('Command cancelled.');if(!demo)await queue.send(bytes);if(token!==epoch)throw Error('Command cancelled.');}
function checkReady(){if(!ready)throw Error('Connect your WalkingPad first.');if(!demo&&Date.now()-lastStatus>5000)throw Error('Status is stale. Wait for fresh Bluetooth data or reconnect.');}
async function setSpeed(speed,token){await send(command(1,Math.round(speed*10)),token);target=speed;targetSince=Date.now();if(demo)actual=speed;}
async function begin(speed,token){
  checkReady();await send(command(2,1),token);
  // P1 stores start speed as a 24-bit preference value (0.1 km/h).
  const value=Math.round(speed*10),packet=new Uint8Array([247,166,4,0,0,0,value,(166+4+value)&255,253]);
  await send(packet,token);await send(command(4,1),token);await setSpeed(speed,token);
  active=true;lastTick=Date.now();await holdScreen();
}
async function stop(reason='Stopped.',pause=false){
  const token=++epoch;queue?.invalidate();active=false;busy=false;target=0;releaseScreen();
  if(pause&&timeline?.state==='running')timeline.pause(Date.now());
  if(!pause){$('timer').textContent='00:00';$('progress').value=timeline?.state==='complete'?100:0;timeline=null;}
  $('phase').textContent=pause?'PAUSED':'STOP REQUESTED';$('stage').textContent=reason;render();
  if(demo){actual=0;message(reason);$('phase').textContent=pause?'PAUSED':'STOPPED';render();return;}
  busy=true;render();
  try{
    if(!ready)throw Error('No Bluetooth connection.');
    await send(command(1,0),token);await send(command(2,2),token);
    const since=Date.now();await send(command(0,0),token);
    const deadline=Date.now()+5000;
    while(token===epoch&&Date.now()<deadline&&!(lastStatus>=since&&actual===0))await new Promise(r=>setTimeout(r,100));
    if(token!==epoch)return;
    if(!(lastStatus>=since&&actual===0))throw Error('The pad did not confirm zero speed.');
    message(reason+' The pad reports zero speed.');$('phase').textContent=pause?'PAUSED':'STOPPED';
  }catch(e){if(token===epoch)message(`${reason} Stop could not be confirmed. Use the pad’s power switch. ${e.message}`);}
  finally{if(token===epoch){busy=false;render();}}
}
async function startIntervals(){
  if(busy||active)return;
  enableCountdownAudio();
  let token;
  try{
    checkReady();if(!timeline||timeline.state!=='paused'){if(!$('plan').reportValidity())return;timeline=new Timeline(makePlan(config()));}
    busy=true;token=++epoch;render();message('Starting interval walk…');
    await begin(timeline.stage.speed,token);if(token!==epoch)return;
    timeline.start(Date.now());message('Intervals running. Keep this tab open; Stop or Space stops the belt.');
  }catch(e){if(token===undefined)message(e.message);else if(token===epoch)await stop(e.message);}
  finally{if(token===epoch){busy=false;render();}}
}
$('start').onclick=startIntervals;
$('pause').onclick=()=>stop('Paused. Press Resume intervals to continue.',true);
$('stop').onclick=()=>stop('Walk ended.');
$('manual').onclick=async()=>{
  if(busy)return;let token;
  try{
    checkReady();const speed=speedValue($('manualSpeed').value);busy=true;token=++epoch;queue?.invalidate();timeline=null;render();
    if(active)await setSpeed(speed,token);else await begin(speed,token);
    if(token!==epoch)return;$('phase').textContent='STEADY WALK';$('stage').textContent=`Target ${speed.toFixed(1)} km/h`;$('timer').textContent='—';$('progress').value=0;message('Steady walk running. Press Stop to finish.');
  }catch(e){if(token===undefined)message(e.message);else if(token===epoch)await stop(e.message);}
  finally{if(token===epoch){busy=false;render();}}
};
let ticking=false;
setInterval(async()=>{
  if(ticking||busy)return;ticking=true;
  try{
    const now=Date.now();
    if(active){
      if(now-lastTick>5000){await stop('Timer was delayed. Restart when ready.');return;}lastTick=now;
      if(!demo&&(now-lastStatus>6000||(now-targetSince>10000&&(actual===0||Math.abs(actual-target)>0.6)))){await stop('The pad stopped responding or did not reach the requested speed.');return;}
      if(timeline){const event=timeline.tick(now);if(event==='complete'){await stop('Intervals complete.');return;}if(event==='late'){await stop('Timer was delayed.');return;}if(event==='next'){const token=epoch;await setSpeed(timeline.stage.speed,token);}}
    }
    if(ready&&!demo&&queue.pending===0)await queue.send(command(0,0));render();
  }catch(e){if(active)await stop(e.message);else if(ready)message(e.message);}
  finally{ticking=false;}
},1000);
document.addEventListener('keydown',e=>{if(e.code==='Space'&&!['INPUT','BUTTON'].includes(document.activeElement.tagName)&&ready){e.preventDefault();stop('Stopped with Space.');}});
window.addEventListener('beforeunload',e=>{if(active){e.preventDefault();e.returnValue='Stop the belt before closing.';}});
let voiceClient=null,voicePolling=false,voiceCountdown=0;
async function voiceRequest(body){
  const response=await fetch('/api/voice/local',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(3000)});
  const data=await response.json();if(!response.ok)throw Error(data.error||'Voice control unavailable');return data;
}
$('voiceEnabled').onchange=async()=>{
  try{
    if($('voiceEnabled').checked){checkReady();enableCountdownAudio();const data=await voiceRequest({operation:'register'});voiceClient=data.clientId;voiceCountdown=0;$('voiceStatus').textContent='Alexa control enabled for 10 minutes. Keep this tab open.';}
    else{voiceCountdown++;if(voiceClient)await voiceRequest({operation:'disable',clientId:voiceClient});voiceClient=null;$('voiceStatus').textContent='Alexa control disabled.';}
  }catch(e){$('voiceEnabled').checked=false;voiceClient=null;$('voiceStatus').textContent=e.message;}
};
async function voiceAction(command){
  if(command.expiresAt<=Date.now())return;
  if(command.action==='stop'){voiceCountdown=0;await stop('Alexa requested a stop.');return;}
  if(active||busy||voiceCountdown)return;
  const token=epoch,counter=++voiceCountdown;
  for(let seconds=3;seconds>0;seconds--){
    if(!voiceClient||!$('voiceEnabled').checked||counter!==voiceCountdown||token!==epoch||!ready||active||busy||Date.now()>command.expiresAt){voiceCountdown=0;return;}
    message(`Alexa: starting in ${seconds}… Press Stop to cancel.`);countdownBeep();
    await new Promise(r=>setTimeout(r,1000));
  }
  voiceCountdown=0;
  if(token!==epoch||!voiceClient||!ready||active||busy||Date.now()>command.expiresAt)return;
  if(command.action==='intervals')await startIntervals();else await $('manual').onclick();
}
setInterval(async()=>{
  if(!voiceClient||voicePolling)return;voicePolling=true;
  try{
    if(!ready){$('voiceEnabled').checked=false;await $('voiceEnabled').onchange();return;}
    const data=await voiceRequest({operation:'poll',clientId:voiceClient});
    for(const command of data.commands||[])void voiceAction(command).catch(e=>message(e.message));
  }catch(e){voiceClient=null;voiceCountdown++;$('voiceEnabled').checked=false;$('voiceStatus').textContent=e.message;}
  finally{voicePolling=false;}
},1000);
render();
