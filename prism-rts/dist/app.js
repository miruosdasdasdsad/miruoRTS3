import { World, MAP, clamp } from './engine.js';
import { Renderer } from './render.js';
import { fieldAction } from './interaction.js';
import { visionRadius } from './fog.js';
import { CORE_HOLD_MS, coreFromHit, previewCoreDrop } from './core-drag.js';
import { productionOrder, productionUnits, buildingWorkState, coreWorkState } from './production.js';
import { wheelGeometry, wheelPick, wheelItemPoint } from './command-wheel.js';
import { MatchRecorder } from './telemetry.js';
import { DEFAULT_BALANCE } from './balance.js';
import { BALANCE_KEY, MAP_KEY, readSavedBalance, readSavedMap, saveReport, downloadJSON } from './lab-storage.js';
const $ = selector => document.querySelector(selector);
window.name='prism-battle';
const fmt = s => `${String(Math.floor(s/60)).padStart(2,'0')}:${String(Math.floor(s%60)).padStart(2,'0')}`;
let activeSavedBalance=readSavedBalance();
let activeSavedMap=readSavedMap();
let world=new World({balance:activeSavedBalance||{},map:activeSavedMap}),started=false,paused=true,speed=1,mode=null,lastUI=0,accumulator=0,seenEvent=null,resultShown=false;
let BUILDINGS=world.buildings,UNITS=world.units,recorder=new MatchRecorder(world),lastReportSave=-Infinity,reportStorageWarning=false;
const technologyTypes=Object.keys(BUILDINGS).filter(type=>BUILDINGS[type].technology);
let sameType=null,wheel=null;
const canvas=$('#game'),renderer=new Renderer(canvas,$('#minimap'),()=>world),selection=renderer.selected;
selection.add(world.base(0).id);
let toastTimer,alertTimer;
function toast(message){$('#toast').textContent=message;$('#toast').classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').classList.remove('show'),3000);}
function alert(message){$('#battle-message').textContent=message;$('#battle-message').classList.add('show');clearTimeout(alertTimer);alertTimer=setTimeout(()=>$('#battle-message').classList.remove('show'),5500);}
function selected(){return [...selection].map(id=>world.byId(id)).filter(entity=>world.canSee(0,entity));}
function select(ids,append=false,toggle=false){closeWheel();if(!append||selected().some(e=>e.kind!=='unit'||e.team!==0))selection.clear();ids.forEach(id=>{if(toggle&&selection.has(id))selection.delete(id);else selection.add(id);});sameType=null;cancelMode();updateUI(true);}
function ensureStarted(){if(!started){toast('先点击“开始作战”进入战役');return false;}if(world.result){toast('本局已结束，可以重新开始');return false;}return true;}
function focus(e){if(e){renderer.camera.x=e.x;renderer.camera.y=e.y;renderer.clampCamera();}}
function focusCapture(){if(world.capturePoint){focus(world.capturePoint);closeWheel();toast(`中心据点：派部队进入圆环，独占每 ${world.capturePoint.duration} 秒获得 1 个核心`);}}
function captureStatus(point){return point.contested?'双方争夺 · 计时暂停':point.owner===0?'我方独占':point.owner===1?'敌方独占':'无人占领';}
function objectivesUI(){
  const point=world.capturePoint,hud=$('#capture-hud');hud.hidden=!point;$('.battlefield').classList.toggle('has-capture',!!point);if(!point)return;
  if(!world.captureKnown(0)){
    hud.dataset.owner='neutral';$('#capture-status').textContent='视野外 · 待侦察';$('#capture-timer').textContent='--:--';$('#capture-progress').style.width='0%';
    $('#capture-note').textContent=`派兵侦察 · 独占每 ${point.duration} 秒 +1 核心`;
    hud.setAttribute('aria-label','定位中央据点，当前视野外，派兵侦察后查看占领状态；保留选择');return;
  }
  const remaining=Math.max(0,Math.ceil(point.duration-point.progress)),state=captureStatus(point),team=point.contested?'contested':point.owner===0?'friendly':point.owner===1?'hostile':'neutral';
  hud.dataset.owner=team;$('#capture-status').textContent=state;$('#capture-timer').textContent=fmt(remaining);$('#capture-progress').style.width=`${clamp(point.progress/point.duration,0,1)*100}%`;
  $('#capture-note').textContent=point.contested?'清除敌军后继续当前进度':point.owner==null?`派兵进入 · 每 ${point.duration} 秒 +1 核心`:`${paused&&started?'战役暂停 · ':''}${point.owner===0?'我方':'敌方'}下一核心 · 点击定位`;
  hud.setAttribute('aria-label',`定位中心据点，${state}，${point.owner==null?'派兵独占 '+point.duration+' 秒获得核心':'本轮剩余 '+remaining+' 秒'}；只移动视角，保留选择`);
}
function closeWheel(){wheel=null;$('#command-wheel').hidden=true;}

function openWheel(building,held=false){if(!building||building.team!==0||building.kind!=='building'||building.construction||!world.canSee(0,building))return;select([building.id]);wheel={id:building.id,held,items:[],key:''};updateUI(true);}
function positionWheel(){if(!wheel)return;const b=world.byId(wheel.id);if(!b||!world.canSee(0,b)||!renderer.visible(b.x,b.y,0)){closeWheel();return;}const g=wheelGeometry(renderer.screen(b.x,b.y),renderer.width,renderer.height),el=$('#command-wheel');wheel.geometry=g;el.style.left=g.x+'px';el.style.top=g.y+'px';el.style.width=el.style.height=g.radius*2+'px';}

function setMode(value){if(value)closeWheel();mode=value;renderer.placement=null;$('#mode-banner').hidden=!mode;$('#attack-btn').classList.toggle('active',mode?.kind==='attack');canvas.style.cursor=mode?'crosshair':'default';$('#cancel-mode').textContent=mode?.kind==='waypoints'?'结束追加':'取消 ×';$('#deselect-btn').innerHTML=`<span>×</span> ${mode?'取消模式':'取消选择'}`;if(mode)$('#mode-text').textContent=mode.kind==='build'?`${BUILDINGS[mode.type].name}已就绪 · 左键放置 / 右键退出`:mode.kind==='rally'?'左键点空地设置集结点 · 右键取消':mode.kind==='waypoints'?'左键依次追加指令 · 右键结束追加':'左键攻击移动 · 右键取消';}
function cancelMode(){setMode(null);}
function start(){if(started)return;if(JSON.stringify(readSavedBalance())!==JSON.stringify(activeSavedBalance)||JSON.stringify(readSavedMap())!==JSON.stringify(activeSavedMap))reset();const d=$('#difficulty').value;world.config.difficulty=d;world.nextRaid=d==='easy'?180:d==='hard'?80:120;started=true;paused=false;$('#start-card').hidden=true;renderer.home();alert('先建电场与兵营，再按地图布局探索资源、展开进攻。');world.log(`建议先建电场、兵营并接入核心。${world.capturePoint?`独占据点每 ${world.capturePoint.duration} 秒再得一个核心。`:'本地图未设置占领据点。'}`);persistReport(true);updateUI(true);}
function reset(){cancelCoreGesture();persistReport(true);recorder.dispose();activeSavedBalance=readSavedBalance();activeSavedMap=readSavedMap();world=new World({difficulty:$('#difficulty').value,balance:activeSavedBalance||{},map:activeSavedMap});BUILDINGS=world.buildings;UNITS=world.units;recorder=new MatchRecorder(world);lastReportSave=-Infinity;reportStorageWarning=false;started=false;paused=true;accumulator=0;speed=1;resultShown=false;seenEvent=null;sameType=null;closeWheel();selection.clear();selection.add(world.base(0).id);cancelMode();renderer.home();$('#start-card').hidden=false;$('#result-card').hidden=true;$('#game-speed').value='1';$('#energy-rate').value=world.config.rate;$('#ai-enabled').checked=true;$('#god-mode').checked=false;for(const d of document.querySelectorAll('dialog'))d.close();updateBalanceNotice();updateUI(true);}
function persistReport(force=false){
  if(!started||(!force&&world.time-lastReportSave<5))return;
  lastReportSave=world.time;
  try{saveReport(recorder.toJSON(world));reportStorageWarning=false;}
  catch(error){if(!reportStorageWarning){toast(error.message);reportStorageWarning=true;}}
}
function markDebug(label){recorder.markDebug(label,world.time);persistReport(true);}
function updateBalanceNotice(){const pending=readSavedBalance(),baseline=!activeSavedBalance||JSON.stringify(activeSavedBalance)===JSON.stringify(DEFAULT_BALANCE);$('#balance-status').textContent=JSON.stringify(pending)===JSON.stringify(activeSavedBalance)?baseline?'平衡基准已应用 · 双方共用配置':'自定义数值已应用 · 双方共用配置':'已保存新配置 · 下局开始时应用';const nextMap=readSavedMap();$('#sector-name').textContent=activeSavedMap?.name||'棱镜战场';$('#map-status').textContent=JSON.stringify(nextMap)===JSON.stringify(activeSavedMap)?`地图：${activeSavedMap?.name||'棱镜战场'}`:`新地图：${nextMap?.name||'棱镜战场'} · 下局开始时应用`;}
function togglePause(){if(ensureStarted()){paused=!paused;updateUI(true);}}
function startBuild(type){
  if(!ensureStarted())return;const job=world.activeConstruction(world.base(0));
  if(job){if(job.type!==type){toast('请先放置当前建筑，或拔核取消未完成的建造');return;}if(job.remaining===0)setMode({kind:'build',type});else toast('建筑正在生产，完成后再次点击放置');}
  else{const result=world.startBuilding(0,type);toast(result.ok?'建造已开始，完成后点击图标放置':result.reason);}
  updateUI(true);
}
function allArmy(){if(!ensureStarted())return;const a=world.all(0,'unit');if(!a.length){toast('还没有部队，请在兵营或战车工厂生产');return;}select(a.map(e=>e.id));closeWheel();toast(`已选择 ${a.length} 个单位，点地面移动，点敌人攻击`);}
function attackMode(){if(!ensureStarted())return;if(!selected().some(e=>e.kind==='unit'&&e.team===0)){toast('请先选择要攻击移动的部队');return;}setMode(mode?.kind==='attack'?null:{kind:'attack'});closeWheel();}
function selectType(){const unit=selected().find(e=>e.kind==='unit'&&e.team===0);if(!unit)return;const wholeMap=sameType===unit.type;select(world.all(0,'unit').filter(e=>e.type===unit.type&&(wholeMap||renderer.visible(e.x,e.y,0))).map(e=>e.id));sameType=unit.type;toast(wholeMap?'已选择全地图同类单位':'已选择画面内同类单位，再点一次选择全地图');}
function waypointMode(){if(!ensureStarted())return;if(!selected().some(e=>e.team===0&&e.kind==='unit')){toast('请先选择部队');return;}setMode(mode?.kind==='waypoints'?null:{kind:'waypoints'});closeWheel();}
function showProduction(id){const b=world.byId(id);if(b)openWheel(b);}
function produce(id,type,right=false){
  if(!ensureStarted())return;const result=productionOrder(world,id,type,right);toast(result.message||result.reason);
  updateUI(true);
}
function stopSelected(){if(!ensureStarted())return;const ids=selected().filter(e=>e.team===0&&(e.kind==='unit'||e.kind==='core')).map(e=>e.id);cancelMode();if(!ids.length){toast('请先选择己方部队或核心');return;}world.stop(ids);toast('已停止并原地驻守，后续指令已清空');updateUI(true);}
function coresUI(){
  const cores=world.cores(0);
  for(const c of cores){let card=$(`#core-card-${c.id}`);if(!card){card=document.createElement('button');card.id=`core-card-${c.id}`;card.className='core-card';card.dataset.core=c.id;card.innerHTML='<span class="core-state" aria-hidden="true"></span><span class="core-balance"></span>';card.style.setProperty('--core-color',['#88e6c5','#aa9ae5','#e9c779'][(c.serial-1)%3]);$('#cores').append(card);}const state=coreWorkState(world,c);card.querySelector('.core-state').textContent=paused&&state.kind==='working'?'Ⅱ':state.symbol;card.querySelector('.core-balance').textContent=String(c.energy);card.dataset.state=state.kind;card.classList.toggle('selected',selection.has(c.id)||selection.has(c.dock));card.setAttribute('aria-pressed',String(selection.has(c.id)));card.setAttribute('aria-label',`核心 ${c.serial}，${c.energy} 能量，${{working:'工作中',moving:'移动中',idle:'待命',free:'游离',energy:'等待能量',power:'停电',cap:'部队满额',ready:'已就绪',complete:'已研发',paused:'暂停'}[state.kind]||'未接入'}`);}
  for(const card of $('#cores').children)if(world.byId(Number(card.dataset.core))?.team!==0)card.remove();
  $('#core-count').innerHTML=`${cores.length} <em>CORES</em>`;
  if($('#debug-dialog').open){const options=cores.map(c=>`<option value="${c.id}">核心 ${String(c.serial).padStart(2,'0')}</option>`).join(''),picker=$('#debug-core'),previous=picker.value;if(picker.innerHTML!==options){picker.innerHTML=options;if(cores.some(c=>String(c.id)===previous))picker.value=previous;}}
}
let pointerOnWheel=false;
function researchState(b){
  const technology=BUILDINGS[b.type].technology,core=world.dockedCore(b);
  if(world.technologyActive(0,b.type))return {complete:true};
  if(world.researchInProgress(0,b.type))return {blocked:true};
  return {blocked:!core||!world.grid(0).ok||core.energy<technology.cost};
}
function selectionUI(){const troops=selected().some(e=>e.team===0&&e.kind==='unit');$('.battlefield').classList.toggle('has-troops',troops);$('#select-type').hidden=!troops;$('#waypoints-btn').hidden=!troops;$('#waypoints-btn').classList.toggle('active',mode?.kind==='waypoints');}

function wheelItems(b){
  const items=[];
  if(b.type==='hq')for(const type of ['power','barracks','factory','tower',...technologyTypes]){const d=BUILDINGS[type],job=b.buildJob?.type===type?b.buildJob:null;items.push({kind:'build',type,label:d.name,note:`◇${d.cost} ⏱${d.time} ϟ${d.power<0?'+'+-d.power:'−'+d.power}${job?.remaining===0?' ✓':''}`,active:!!job,disabled:!!b.buildJob&&!job});}
  if(['barracks','factory'].includes(b.type)){
    for(const type of productionUnits(b.type)){const d=UNITS[type],unlocked=world.unitUnlocked(0,type);items.push({kind:'produce',type,label:d.name,note:`◇${d.cost} ⏱${d.time}${unlocked?'':' ▣×'}`,active:b.productionType===type,disabled:!unlocked});}
    items.push({kind:'rally',label:'集结点',note:'⌖'});
  }
  const d=BUILDINGS[b.type];
  if(d.technology){const state=researchState(b);items.push({kind:'research',label:d.technology.name,type:b.type,note:state.complete?'✓':`◇${d.technology.cost} ⏱${d.technology.time}`,active:!!b.researchJob,disabled:state.complete||!!state.blocked});}
  return items;
}
function wheelUI(){
  if(!wheel)return;const b=world.byId(wheel.id);if(!started||world.result||!b||b.team!==0||!world.canSee(0,b)){closeWheel();return;}
  positionWheel();if(!wheel)return;const el=$('#command-wheel'),g=wheel.geometry,core=world.byId(b.core);el.hidden=false;el.classList.toggle('holding',wheel.held);
  if(!wheel.held||!wheel.items.length){
    const items=wheelItems(b),key=JSON.stringify(items)
    if(key!==wheel.key){
      wheel.items=items
      wheel.key=key
      $('#wheel-items').innerHTML=items.map((item,index)=>{
        const icon=item.kind==='rally'?'<span>⚑</span>':`<canvas data-type="${item.type}" width="64" height="44" aria-hidden="true"></canvas>`
        return `<button class="wheel-item ${item.active?'active':''}" data-wheel-index="${index}" ${item.disabled?'disabled':''} aria-label="${item.label}：${item.note}">${icon}<strong>${item.label}</strong><small>${item.note}</small></button>`
      }).join('')
      for(const icon of el.querySelectorAll('canvas')){
        const c=icon.getContext('2d'),type=icon.dataset.type
        c.setTransform(2,0,0,2,32,22)
        c.lineCap=c.lineJoin='round'
        if(UNITS[type])renderer.unitGlyph(type,8.5,UNITS[type].color,undefined,0,c)
        else renderer.glyph(type,10,BUILDINGS[type].color,0,0,c)
      }
    }
  }
  // Reposition buttons after resizing without replacing a pressed element.
  for(const button of el.querySelectorAll('[data-wheel-index]')){const p=wheelItemPoint({x:g.radius,y:g.radius,radius:g.radius},Number(button.dataset.wheelIndex),wheel.items.length);button.style.left=p.x+'px';button.style.top=p.y+'px';}
  $('#wheel-name').textContent=BUILDINGS[b.type].name;$('#wheel-energy').textContent=core?`◇${core.energy}`:BUILDINGS[b.type].acceptsCore?'◇×':b.type==='power'?`ϟ+${-BUILDINGS[b.type].power}`:'⌖';
  const job=b.buildJob||b.job||b.researchJob,state=buildingWorkState(world,b);$('#wheel-state').textContent=state.symbol+(job?.remaining>0?' '+Math.ceil(job.remaining):'');
  $('#wheel-hint').textContent=core?'轮盘内选择 · 越过外圈拉走核心':'轮盘内选择 · 中心松手不执行';
}
function runWheelItem(index){
  if(!wheel)return;const b=world.byId(wheel.id),item=wheel.items[index];if(!b||!item||item.disabled||!ensureStarted())return;
  if(item.kind==='build')startBuild(item.type);
  else if(item.kind==='produce')produce(b.id,item.type);
  else if(item.kind==='rally')setMode({kind:'rally',id:b.id});
  else if(item.kind==='research'){const r=world.research(b.id);toast(r.ok?'已支付能量并开始研发':r.reason);updateUI(true);}
}
$('#command-wheel').addEventListener('pointerdown',()=>pointerOnWheel=true);
document.addEventListener('pointerup',()=>pointerOnWheel=false);document.addEventListener('pointercancel',()=>pointerOnWheel=false);

function updateUI(force=false){
  if(pointerOnWheel&&!force)return;
  for(const id of selection)if(!world.canSee(0,world.byId(id)))selection.delete(id);
  $('#fog-enabled').checked=world.config.fog;
  $('#fog-status').textContent=world.config.fog?'迷雾开启':'全图可见';
  objectivesUI();
  wheelUI();
  const g=world.grid(0);$('#power-stat').innerHTML=`${g.demand} <em>/ ${g.supply}</em>`;$('#power-stat').style.color=g.ok?'':'#fa8b9e';$('#army-stat').innerHTML=`${world.all(0,'unit').length} <em>/ 60</em>`;$('#clock').textContent=fmt(world.time);$('#zoom-label').textContent=`${Math.round(renderer.camera.z*100)}%`;$('#phase-chip').textContent=!started?'待命':world.result?'战斗结束':paused?'已暂停':`${speed}× 作战中`;$('#pause-btn').textContent=paused?'▷':'Ⅱ';$('#pause-btn').setAttribute('aria-label',paused?'继续':'暂停');$('#ai-label').textContent=world.config.ai?`${{easy:'休闲',normal:'标准',hard:'进阶'}[world.config.difficulty]} AI`:'AI 已暂停';coresUI();selectionUI(force);
  const visibleEvents=world.events.filter(event=>world.eventVisible(event));
  const important=visibleEvents.find(e=>(!seenEvent||e.id>seenEvent.id)&&['danger','good'].includes(e.level));if(important)alert(important.text);if(visibleEvents[0])seenEvent=visibleEvents[0];
  if($('#debug-dialog').open)$('#debug-stats').textContent=`时间 ${fmt(world.time)} · 我方 ${world.all(0,'unit').length} 单位 / 敌方 ${world.all(1,'unit').length} 单位 · 电网 ${g.demand}/${g.supply} · ${paused?'已暂停':'运行中'}`;
  if(world.result&&!resultShown)showResult();
}
function showResult(){persistReport(true);resultShown=true;cancelMode();const win=world.result==='victory';$('#result-card').innerHTML=`<span class="eyebrow">${win?'MISSION ACCOMPLISHED':'MISSION FAILED'}</span><h1>${win?'棱镜，照亮胜利。':'基地已失守。'}</h1><p>${win?'敌方建造厂已摧毁，你取得了棱镜盆地的控制权。':'你的建造厂已被摧毁。尝试提前部署防御塔，并让生产建筑持续工作。'}</p><div class="result-numbers"><span><b>${fmt(world.time)}</b><small>作战用时</small></span><span><b>${world.stats[0].kills}</b><small>摧毁目标</small></span><span><b>${world.stats[0].produced}</b><small>生产部队</small></span></div><button class="primary full" id="play-again">再来一局</button><a class="result-lab" href="lab.html#reports" target="prism-lab" data-open-lab>查看本局图表与事件 →</a>`;$('#result-card').hidden=false;$('#play-again').onclick=reset;}

document.addEventListener('click',event=>{
  const b=event.target.closest('button');if(!b)return;
  if(b.dataset.close){$('#'+b.dataset.close).close();return;}
  if(b.hasAttribute('data-wheel-index')){runWheelItem(Number(b.dataset.wheelIndex));return;}
  if(b.hasAttribute('data-focus-capture')){focusCapture();return;}
  if(b.dataset.core){const c=world.byId(Number(b.dataset.core));if(c){select([c.id]);focus(c);toast('已选择核心：点己方建筑装入，或点地面移动');}return;}

});
$('#command-wheel').addEventListener('click',event=>{if(event.target.id!=='wheel-items'&&event.target.id!=='command-wheel'||!wheel)return;const pick=wheelPick(pos(event),wheel.geometry,wheel.items.length);if(pick.kind==='item')runWheelItem(pick.index);});
$('#command-wheel').addEventListener('contextmenu',event=>{event.preventDefault();cancelField();});
function cancelField(){if(cancelCoreGesture())return;if(wheel){closeWheel();updateUI(true);return;}if(mode){cancelMode();updateUI(true);}else select([]);}
$('#start-btn').onclick=start;$('#pause-btn').onclick=togglePause;$('#cancel-mode').onclick=cancelMode;$('#select-army').onclick=allArmy;$('#attack-btn').onclick=attackMode;$('#stop-btn').onclick=stopSelected;$('#deselect-btn').onclick=cancelField;
$('#home-btn').onclick=()=>{closeWheel();focus(world.base(0));};$('#overview-btn').onclick=()=>{closeWheel();renderer.overview();updateUI(true);};$('#zoom-in').onclick=()=>renderer.zoom(1.2);$('#zoom-out').onclick=()=>renderer.zoom(1/1.2);
$('#select-type').onclick=selectType;$('#waypoints-btn').onclick=waypointMode;
$('#help-btn').onclick=()=>{if(started)paused=true;$('#unit-reference').innerHTML='<table><thead><tr><th>兵种</th><th>伤害</th><th>射程</th><th>速度</th><th>视野</th><th>减伤</th></tr></thead><tbody>'+Object.keys(UNITS).map(type=>{const u={team:0,kind:'unit',type},d=world.unitStats(u);return `<tr><td>${d.name}</td><td>${Number(d.damage.toFixed(1))}</td><td>${d.range}</td><td>${Number(d.speed.toFixed(1))}</td><td>${visionRadius(u)}</td><td>${Math.round((1-d.incomingDamage)*100)}%</td></tr>`;}).join('')+'</tbody></table>';$('#help-dialog').showModal();updateUI(true);};
function syncOrientationButton(){const locked=!!document.fullscreenElement,button=$('#orientation-btn');button.textContent=locked?'⤡':'⛶';button.setAttribute('aria-pressed',String(locked));button.title=locked?'退出全屏横屏':'全屏横屏（锁定方向）';button.setAttribute('aria-label',locked?'退出全屏横屏':'全屏横屏并锁定方向');}
async function toggleOrientationLock(){
  if(document.fullscreenElement){try{await document.exitFullscreen();}catch{}return;}
  try{await document.documentElement.requestFullscreen({navigationUI:'hide'});}catch{toast('浏览器拒绝了全屏请求，请关闭系统自动旋转后横握手机');return;}
  // Orientation lock only applies while fullscreen; browsers without the API stay in fullscreen.
  try{if(!screen.orientation?.lock)throw new Error('unsupported');await screen.orientation.lock('landscape');toast('已进入全屏并锁定横屏，再点一次退出');}
  catch{toast('已进入全屏；此浏览器不支持锁定屏幕方向，请关闭系统自动旋转');}
}
document.addEventListener('fullscreenchange',syncOrientationButton);
$('#orientation-btn').onclick=toggleOrientationLock;syncOrientationButton();
$('#debug-btn').onclick=()=>{$('#debug-core').innerHTML=world.cores(0).map(c=>`<option value="${c.id}">核心 ${String(c.serial).padStart(2,'0')}</option>`).join('');$('#debug-dialog').showModal();updateUI(true);};
$('#game-speed').onchange=e=>speed=Number(e.target.value);$('#energy-rate').onchange=e=>{const n=Number(e.target.value);world.config.rate=clamp(Number.isFinite(n)?Math.round(n):world.balance.economy.rate,0,100);e.target.value=world.config.rate;markDebug(`核心产能改为 ${world.config.rate}/秒`);updateUI(true);};$('#ai-enabled').onchange=e=>{world.config.ai=e.target.checked;markDebug(`AI ${world.config.ai?'开启':'关闭'}`);};$('#god-mode').onchange=e=>{world.config.invincible=e.target.checked;markDebug(`我方无敌${world.config.invincible?'开启':'关闭'}`);};
$('#fog-enabled').onchange=e=>{world.config.fog=e.target.checked;renderer.hover=null;markDebug(`战争迷雾${world.config.fog?'开启':'关闭（全图可见）'}`);updateUI(true);};
$('#add-energy').onclick=()=>{const c=world.byId(Number($('#debug-core').value));if(c){c.energy+=500;markDebug(`核心 ${c.serial} 增加 500 能量`);toast(`核心 ${c.serial} 已增加 500 能量`);updateUI(true);}};$('#empty-energy').onclick=()=>{const c=world.byId(Number($('#debug-core').value));if(c){c.energy=0;markDebug(`核心 ${c.serial} 能量清空`);toast(`核心 ${c.serial} 能量已归零`);updateUI(true);}};
function spawn(type,count,team=0){if(!ensureStarted())return;const h=world.base(team);if(!h)return;const units=[];for(let i=0;i<count&&world.all(team,'unit').length<60;i++){const u=world.addUnit(type,team,h.x+(team?-120:120)+(i%3)*46,h.y+120+Math.floor(i/3)*46);if(u)units.push(u);}if(team){const t=world.base(0);if(t)world.command(units.map(u=>u.id),t.x,t.y,t.id,true);}else select(units.map(u=>u.id));markDebug(`生成 ${units.length} 个${team?'敌方':'我方'}${UNITS[type].name}`);toast(`已生成 ${units.length} 个${team?'敌方':'我方'}${UNITS[type].name}`);updateUI(true);}
$('#spawn-infantry').onclick=()=>spawn('infantry',5);$('#spawn-tank').onclick=()=>spawn('tank',2);$('#spawn-enemy').onclick=()=>spawn('infantry',3,1);$('#debug-unit').innerHTML=Object.entries(UNITS).map(([type,d])=>`<option value="${type}">${d.name}</option>`).join('');$('#spawn-selected').onclick=()=>spawn($('#debug-unit').value,2);$('#export-state').onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify({...world.snapshot(),paused,speed,selected:[...selection]},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`prism-battle-${Math.floor(world.time)}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('战场状态已导出');};$('#restart-btn').onclick=reset;

function issueCommand(ids,p,targetId,attackMove,append){
  const result=world.command(ids,p.x,p.y,targetId,attackMove,append);
  if(!result.ok)toast(result.reason);
  else if(result.rejected)toast(`${result.accepted} 个单位接受指令，${result.rejected} 个无法到达或队列已满`);
  else if(result.adjusted)toast('目标不可通行，已选择附近陆地');
  else if(result.queued)toast(`已追加后续指令 · Shift 可继续添加`);
  else if(paused)toast('指令已记录，继续战斗后执行');
  updateUI(true);
}
function setRally(b,p){
  if(!b)return false;
  const radius=Math.max(...productionUnits(b.type).map(type=>UNITS[type].r));
  const dest=world.freePosition(p.x,p.y,radius),origin=world.freePosition(b.x+(b.team?-1:1)*(b.r+34),b.y+35,radius);
  if(!dest||!origin||!world.findPath({...origin,r:radius},dest).length){toast('无法到达此集结点，请选择相连的陆地');return false;}
  b.rally=dest;world.effects.push({type:'order',...dest,life:1.2,max:1.2});toast('集结点已更新');return true;
}
function assignCore(coreId,buildingId){
  const result=world.assign(coreId,buildingId,{swap:true});
  toast(!result.ok?result.reason:result.swapped?result.sourceId?'交换指令已下达，两个核心正在互换建筑':'核心正在接入，原核心已卸到建筑旁':'核心正在前往目标建筑');
  if(result.ok){select([buildingId]);closeWheel();}
  return result;
}
function fieldClick(sx,sy,right=false,shift=false){
  if(right){cancelField();return;}
  if(!ensureStarted())return;
  const p=renderer.world(sx,sy),hit=renderer.hit(sx,sy),sel=selected(),action=fieldAction({mode,selection:sel,hit,shift});
  if(action.kind==='build'){const result=world.deployBuilding(0,mode.type,p.x,p.y);if(result.ok){cancelMode();toast('建筑已放置并开始运行');updateUI(true);}else toast(result.reason);return;}
  if(action.kind==='rally'){if(setRally(action.building||world.byId(mode?.id),p)&&mode?.kind==='rally')cancelMode();return;}
  if(action.kind==='attack'||action.kind==='waypoints'){
    if(hit?.kind==='core'&&hit.team===1){toast('核心不能被武器攻击');return;}
    issueCommand(sel.filter(e=>e.team===0&&e.kind==='unit').map(e=>e.id),hit?.kind==='core'&&hit.team===-1?hit:p,action.targetId,action.kind==='attack',shift||action.kind==='waypoints');if(action.kind==='attack'&&!shift)cancelMode();return;
  }
  if(action.kind==='dock'){assignCore(action.core.id,action.building.id);return;}
  if(action.kind==='select'){if(action.entity.team===0&&action.entity.kind==='building')openWheel(action.entity);else select([action.entity.id],action.append,action.append);return;}
  if(action.kind==='protected-core'){toast('核心不能被武器攻击');return;}
  if(action.kind==='cannot-attack'){toast('能量核心没有攻击能力');return;}
  if(action.kind==='cannot-collect'){toast('请派作战部队靠近拾取，能量核心不能认领其他核心');return;}
  if(action.kind==='cannot-capture'){toast('只有作战部队能占领据点，能量核心不计入占领');return;}
  if(action.kind==='command'){issueCommand(action.movers.map(e=>e.id),hit?.kind==='core'&&hit.team===-1?hit:p,action.targetId,false,shift);return;}
  select([]);
}
const pointers=new Map(),cameraKeys=new Set();let gesture=null,pinch=null,multiTouch=false,hoverPosition=null,coreHoldTimer=null;
function pos(e){const r=canvas.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top};}
function clearCorePreview(){clearTimeout(coreHoldTimer);coreHoldTimer=null;renderer.coreHold=null;renderer.coreDrag=null;$('#core-drag-status').hidden=true;}
function cancelCoreGesture(){
  if(!gesture?.coreCandidate&&!gesture?.coreActive&&!gesture?.buildingCandidate&&!gesture?.wheelActive)return false;
  clearCorePreview();closeWheel();gesture=null;renderer.box=null;canvas.style.cursor='default';return true;
}
function activateBuildingWheel(){
  const g=gesture,b=world.byId(g?.buildingCandidate);if(!g||!b||!started||world.result){clearCorePreview();return;}
  clearTimeout(coreHoldTimer);coreHoldTimer=null;renderer.coreHold=null;renderer.box=null;g.box=false;g.wheelActive=true;g.choice=null;openWheel(b,true);g.wheelEntered=!!wheel&&wheelPick(g.last,wheel.geometry,wheel.items.length).kind!=='outside';
}
function updateHeldWheel(p){
  if(!gesture?.wheelActive||!wheel)return;positionWheel();if(!wheel){cancelCoreGesture();return;}
  const pick=wheelPick(p,wheel.geometry,wheel.items.length);gesture.choice=pick.kind==='item'?pick.index:null;if(pick.kind!=='outside')gesture.wheelEntered=true;
  for(const button of $('#command-wheel').querySelectorAll('[data-wheel-index]'))button.classList.toggle('hovered',Number(button.dataset.wheelIndex)===gesture.choice);
  if(pick.kind==='outside'&&gesture.drag&&gesture.wheelEntered){const c=world.byId(gesture.coreCandidate);if(c&&c.dock===gesture.sourceId){gesture.wheelActive=false;activateCoreGesture();}else $('#wheel-hint').textContent='此建筑没有可拉走的核心';}
}
function activateCoreGesture(){
  const g=gesture,c=world.byId(g?.coreCandidate);
  if(!g||!c||!started||world.result||(g.holdRequired&&c.dock!==g.sourceId)){clearCorePreview();return false;}
  clearTimeout(coreHoldTimer);coreHoldTimer=null;g.coreActive=true;g.box=false;renderer.box=null;renderer.coreHold=null;
  select([c.id]);canvas.style.cursor='grabbing';
  $('#core-drag-status').hidden=false;
  updateCorePreview(g.last,true);
  return true;
}
function updateCorePreview(p,force=false){
  if(!gesture?.coreActive)return;
  if(!world.byId(gesture.coreCandidate)||world.result){cancelCoreGesture();return;}
  const previous=renderer.coreDrag,now=performance.now();
  if(!force&&previous&&now-previous.updatedAt<70){previous.pointer=p;return;}
  const inside=p.x>=0&&p.y>=0&&p.x<=renderer.width&&p.y<=renderer.height;
  const point=renderer.world(p.x,p.y),hit=inside?renderer.hit(p.x,p.y):null;
  const preview=inside?previewCoreDrop(world,gesture.coreCandidate,point,hit):{ok:false,label:'移回战场后松手，或取消调度'};
  renderer.coreDrag={coreId:gesture.coreCandidate,pointer:p,preview,updatedAt:now};
  const core=world.byId(gesture.coreCandidate),text=`核心 ${String(core.serial).padStart(2,'0')} · ${gesture.drag?preview.label:'已抓取 · 拖动调度，原地松开仅选中'} · ${gesture.pointerType==='mouse'?'右键 / Esc':'双指'}取消`;
  const status=$('#core-drag-status');if(status.textContent!==text)status.textContent=text;status.dataset.valid=String(preview.ok);
}
function updateCoreGesture(dt){
  if(!gesture?.coreActive)return;
  const p=gesture.last;
  if(gesture.drag&&p.x>=0&&p.y>=0&&p.x<=renderer.width&&p.y<=renderer.height){
    const edge=28,dx=p.x<edge?1-p.x/edge:p.x>renderer.width-edge?-(p.x-renderer.width+edge)/edge:0,dy=p.y<edge?1-p.y/edge:p.y>renderer.height-edge?-(p.y-renderer.height+edge)/edge:0;
    if(dx||dy)renderer.pan(dx*320*dt,dy*320*dt);
  }
  updateCorePreview(p);
}
function updateHover(){
  if(!hoverPosition)return;
  const p=hoverPosition,w=renderer.world(p.x,p.y);renderer.hover=renderer.hit(p.x,p.y);renderer.groundHover=w;
  if(mode?.kind==='build'){const placement=world.placement(0,mode.type,w.x,w.y);renderer.placement={...w,type:mode.type,...placement};}
  const action=fieldAction({mode,selection:selected(),hit:renderer.hover});
  canvas.style.cursor=gesture?.coreActive?'grabbing':gesture?.drag&&!gesture.box?'grabbing':['protected-core','cannot-attack','cannot-collect','cannot-capture'].includes(action.kind)||(action.kind==='dock'&&!BUILDINGS[action.building.type].acceptsCore)?'not-allowed':['build','attack','waypoints','command','rally'].includes(action.kind)?'crosshair':renderer.hover?'pointer':'default';
}
canvas.addEventListener('contextmenu',e=>{e.preventDefault();cancelCoreGesture();});
function pointerStart(e){
  e.preventDefault();if(e.button===2&&cancelCoreGesture())return;
  canvas.setPointerCapture(e.pointerId);const p=pos(e);pointers.set(e.pointerId,p);
  if(pointers.size===2){multiTouch=true;const[a,b]=[...pointers.values()];pinch={d:Math.hypot(a.x-b.x,a.y-b.y),x:(a.x+b.x)/2,y:(a.y+b.y)/2};clearCorePreview();closeWheel();renderer.box=null;gesture=null;hoverPosition=null;return;}
  const mouse=e.pointerType==='mouse';
  const hit=renderer.hit(p.x,p.y),allowed=started&&!world.result&&!mode&&e.button===0,core=allowed?coreFromHit(world,hit):null,building=allowed&&hit?.team===0&&hit.kind==='building'&&!hit.construction?hit:null;
  if(wheel)closeWheel();
  gesture={id:e.pointerId,start:p,last:p,drag:false,button:e.button,box:mouse&&e.button===0&&!mode,shift:e.shiftKey,pointerType:e.pointerType,coreCandidate:core?.id,buildingCandidate:building?.id,sourceId:core?.dock,holdRequired:!!building,coreActive:false,wheelActive:false};
  if(building||core){renderer.coreHold={coreId:core?.id,entityId:hit.id,startedAt:performance.now(),duration:CORE_HOLD_MS};coreHoldTimer=setTimeout(building?activateBuildingWheel:activateCoreGesture,CORE_HOLD_MS);}
}
canvas.addEventListener('pointerdown',pointerStart);
// A second finger may land on the newly opened wheel rather than the canvas.
document.addEventListener('pointerdown',e=>{if(e.pointerType==='touch'&&e.target!==canvas&&pointers.size)pointerStart(e);},true);

canvas.addEventListener('pointermove',e=>{
  // A second mouse button changes buttons on pointermove rather than producing
  // another pointerdown while the primary button is held.
  if((e.buttons&2)&&(gesture?.coreCandidate||gesture?.coreActive||gesture?.buildingCandidate||gesture?.wheelActive)){cancelCoreGesture();return;}
  const p=pos(e);if(e.pointerType==='mouse'){hoverPosition=p;updateHover();}
  if(!pointers.has(e.pointerId))return;pointers.set(e.pointerId,p);
  if(pointers.size>=2){const[a,b]=[...pointers.values()],d=Math.hypot(a.x-b.x,a.y-b.y),x=(a.x+b.x)/2,y=(a.y+b.y)/2;if(pinch){renderer.zoom(d/Math.max(1,pinch.d),x,y);renderer.pan(x-pinch.x,y-pinch.y);}pinch={d,x,y};return;}
  if(!gesture||multiTouch)return;
  if(Math.hypot(p.x-gesture.start.x,p.y-gesture.start.y)>(e.pointerType==='mouse'?5:9)){
    if((gesture.coreCandidate||gesture.buildingCandidate)&&!gesture.coreActive&&!gesture.wheelActive){
      if(!gesture.holdRequired)activateCoreGesture();
      else{clearCorePreview();gesture.coreCandidate=null;gesture.buildingCandidate=null;}
    }
    gesture.drag=true;
  }
  if(gesture.wheelActive){gesture.last=p;updateHeldWheel(p);return;}
  if(gesture.coreActive){gesture.last=p;updateCorePreview(p);return;}
  if(gesture.drag){if(gesture.box)renderer.box={x1:gesture.start.x,y1:gesture.start.y,x2:p.x,y2:p.y};else renderer.pan(p.x-gesture.last.x,p.y-gesture.last.y);}
  gesture.last=p;
});
function pointerEnd(e,cancelled=false){
  const p=pos(e);pointers.delete(e.pointerId);
  if(multiTouch){if(!pointers.size){multiTouch=false;pinch=null;gesture=null;}return;}
  if(gesture?.id===e.pointerId&&!cancelled){
    if(gesture.wheelActive&&gesture.drag)updateHeldWheel(p);
    if(gesture.wheelActive){const index=gesture.choice;if(wheel){wheel.held=false;for(const b of $('#command-wheel').querySelectorAll('.hovered'))b.classList.remove('hovered');}if(index!==null&&index!==undefined)runWheelItem(index);else if(wheel&&wheelPick(p,wheel.geometry,wheel.items.length).kind==='outside')closeWheel();}
    else if(gesture.coreActive){
      if(gesture.drag){updateCorePreview(p,true);const {preview,coreId}=renderer.coreDrag||{};
        if(!preview?.ok)toast(preview?.label||'调度已取消');
        else if(preview.kind==='dock')assignCore(coreId,preview.buildingId);
        else if(preview.kind==='move')issueCommand([coreId],preview.point,null,false,false);
      }
    }
    else if(gesture.drag&&gesture.box){const b=renderer.box;if(b&&started&&!world.result){select(world.all(0,'unit').filter(e=>{const p=renderer.screen(e.x,e.y);return p.x>=Math.min(b.x1,b.x2)&&p.x<=Math.max(b.x1,b.x2)&&p.y>=Math.min(b.y1,b.y2)&&p.y<=Math.max(b.y1,b.y2);}).map(e=>e.id),gesture.shift);}}
    else if(!gesture.drag&&gesture.button!==1)fieldClick(p.x,p.y,gesture.button===2,gesture.shift);
  }
  if(cancelled)closeWheel();clearCorePreview();renderer.box=null;gesture=null;updateHover();updateUI(true);
}
canvas.addEventListener('pointerup',e=>pointerEnd(e));canvas.addEventListener('pointercancel',e=>pointerEnd(e,true));canvas.addEventListener('wheel',e=>{e.preventDefault();const p=pos(e);renderer.zoom(Math.exp(-e.deltaY*.0014),p.x,p.y);},{passive:false});
canvas.addEventListener('lostpointercapture',e=>{if(pointers.has(e.pointerId))pointerEnd(e,true);});
canvas.addEventListener('pointerleave',()=>{hoverPosition=null;renderer.hover=null;renderer.groundHover=null;if(!gesture)renderer.placement=null;});
canvas.addEventListener('dblclick',e=>{if(!started||mode||e.button!==0)return;const p=pos(e),hit=renderer.hit(p.x,p.y);if(hit?.team===0&&hit.kind==='unit')select(world.all(0,'unit').filter(u=>u.type===hit.type&&renderer.visible(u.x,u.y,0)).map(u=>u.id),e.shiftKey);else if(hit?.team===0&&['barracks','factory'].includes(hit.type))showProduction(hit.id);});
$('#minimap').addEventListener('contextmenu',e=>e.preventDefault());$('#minimap').addEventListener('pointerdown',e=>{e.preventDefault();if(e.button===2){cancelField();return;}if(e.button!==0)return;const r=e.target.getBoundingClientRect();renderer.camera.x=(e.clientX-r.left)/r.width*MAP.w;renderer.camera.y=(e.clientY-r.top)/r.height*MAP.h;renderer.clampCamera();});
document.addEventListener('keydown',e=>{if(/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)||document.querySelector('dialog[open]'))return;const k=e.key.toLowerCase();if(['arrowup','arrowdown','arrowleft','arrowright'].includes(k)){e.preventDefault();cameraKeys.add(k);return;}if(e.repeat||e.ctrlKey||e.metaKey||e.altKey)return;if(k==='escape'){if(!cancelCoreGesture()){if(wheel){closeWheel();}else cancelMode();updateUI(true);}return;}if(gesture?.coreActive||gesture?.wheelActive)return;if(k===' '){e.preventDefault();togglePause();return;}if(k==='f')allArmy();if(k==='a')attackMode();if(k==='s')stopSelected();if(k==='h')$('#home-btn').click();if(k==='c')focusCapture();if(k==='+'||k==='=')renderer.zoom(1.15);if(k==='-')renderer.zoom(1/1.15);});
document.addEventListener('keyup',e=>cameraKeys.delete(e.key.toLowerCase()));
window.addEventListener('blur',()=>{pointerOnWheel=false;closeWheel();clearCorePreview();cameraKeys.clear();pointers.clear();gesture=null;pinch=null;multiTouch=false;renderer.box=null;hoverPosition=null;renderer.hover=null;renderer.groundHover=null;});
document.addEventListener('visibilitychange',()=>{if(document.hidden){cancelCoreGesture();if(started&&!world.result){paused=true;accumulator=0;}persistReport(true);}});
window.addEventListener('pagehide',()=>persistReport(true));
window.addEventListener('storage',event=>{if([BALANCE_KEY,MAP_KEY,null].includes(event.key)){updateBalanceNotice();toast('实验室配置已更新，下局开始时应用。');}});
window.addEventListener('focus',updateBalanceNotice);
document.addEventListener('click',event=>{if(event.target.closest('#open-lab,[data-open-lab]')){if(started)paused=true;persistReport(true);updateUI(true);}});
$('#export-report').onclick=()=>{if(!started){toast('请先开始一局作战以记录图表。');return;}const report=recorder.toJSON(world);downloadJSON(report,`prism-match-${report.matchId}.json`);toast('已导出本局历史、配置和调试标记');};
window.addEventListener('resize',()=>{if(gesture?.wheelActive||gesture?.coreActive)cancelCoreGesture();positionWheel();});

if(document.modelContext?.registerTool){const lifetime=new AbortController();const definitions=[{name:'read_battle_state',title:'读取战场状态',description:'Read the local RTS simulation, individual core energy, power and selected units.',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,untrustedContentHint:false},execute:()=>({...world.snapshot(),paused,speed,selection:[...selection]})},{name:'set_battle_paused',title:'暂停或继续战斗',description:'Pause or resume the already started local battle, using the same control as the pause button.',inputSchema:{type:'object',properties:{paused:{type:'boolean'}},required:['paused'],additionalProperties:false},annotations:{readOnlyHint:false,untrustedContentHint:false},execute:input=>{if(typeof input?.paused!=='boolean')throw new Error('paused must be boolean');if(!started||world.result)throw new Error('No active battle');paused=input.paused;updateUI(true);return{paused};}}];for(const d of definitions){try{Promise.resolve(document.modelContext.registerTool(d,{signal:lifetime.signal})).catch(()=>{});}catch{}}window.addEventListener('pagehide',()=>lifetime.abort(),{once:true});}
let previous=performance.now();
function frame(now){const dt=Math.min(.1,(now-previous)/1000);previous=now;if(cameraKeys.size&&!document.querySelector('dialog[open]')){const dx=Number(cameraKeys.has('arrowleft'))-Number(cameraKeys.has('arrowright')),dy=Number(cameraKeys.has('arrowup'))-Number(cameraKeys.has('arrowdown')),length=Math.hypot(dx,dy)||1;renderer.pan(dx/length*520*dt,dy/length*520*dt);}if(started&&!paused&&!world.result){accumulator+=dt*speed;let steps=0;while(accumulator>=1/30&&steps++<16){world.update(1/30);recorder.update(world);accumulator-=1/30;}}persistReport();positionWheel();updateCoreGesture(dt);updateHover();renderer.draw(dt);if(now-lastUI>160){updateUI();lastUI=now;}requestAnimationFrame(frame);}
$('#energy-rate').value=world.config.rate;updateBalanceNotice();updateUI(true);requestAnimationFrame(frame);
