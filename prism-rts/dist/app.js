import { World, MAP, clamp } from './engine.js';
import { Renderer } from './render.js';
import { fieldAction } from './interaction.js';
import { TAP_SLOP, BOX_HOLD_MS, dragAction, doubleTap, unitsInBox, edgeScroll, cameraAnchor, panZoom } from './touch.js'
import { visionRadius } from './fog.js';
import { CORE_HOLD_MS, coreFromHit, previewCoreDrop } from './core-drag.js';
import { productionOrder, productionUnits, buildingWorkState, coreWorkState } from './production.js';
import { wheelGeometry, wheelPick, wheelItemPoint } from './command-wheel.js';
import { MatchRecorder } from './telemetry.js';
import { DEFAULT_BALANCE } from './balance.js';
import { BALANCE_KEY, MAP_KEY, readSavedBalance, readSavedMap, saveReport, downloadJSON } from './lab-storage.js';
const $ = selector => document.querySelector(selector);
window.name='prism-battle';
const icons = { hq:'▣', power:'ϟ', barracks:'▤', factory:'⬡', tower:'⌖', academy:'⌘', arsenal:'⬟', mobility:'»', infantry:'♟', tank:'⬢', sniper:'⊕', rocketeer:'↟', striker:'»', heavyTank:'⬣', artillery:'⌖', scout:'◇', core:'◈', cache:'▧', relay:'◎' };
const fmt = s => `${String(Math.floor(s/60)).padStart(2,'0')}:${String(Math.floor(s%60)).padStart(2,'0')}`;
let activeSavedBalance=readSavedBalance();
let activeSavedMap=readSavedMap();
let world=new World({balance:activeSavedBalance||{},map:activeSavedMap}),started=false,paused=true,speed=1,mode=null,lastUI=0,accumulator=0,seenEvent=null,resultShown=false;
let BUILDINGS=world.buildings,UNITS=world.units,recorder=new MatchRecorder(world),lastReportSave=-Infinity,reportStorageWarning=false;
const technologyTypes=Object.keys(BUILDINGS).filter(type=>BUILDINGS[type].technology);
let sameType=null,wheel=null;
const field = $('.battlefield')
const touchUI = () => document.documentElement.classList.contains('touch-ui')
if (navigator.maxTouchPoints || matchMedia('(pointer: coarse)').matches) document.documentElement.classList.add('touch-ui')
const canvas=$('#game'),renderer=new Renderer(canvas,$('#minimap'),()=>world),selection=renderer.selected;
selection.add(world.base(0).id);
let toastTimer,alertTimer;
function clearToast() {
  clearTimeout(toastTimer)
  $('#toast').classList.remove('show')
}
function toast(message) {
  clearToast()
  $('#toast').textContent = message
  $('#toast').classList.add('show')
  toastTimer = setTimeout(clearToast,touchUI() ? 2000 : 3000)
}
function alert(message){$('#battle-message').textContent=message;$('#battle-message').classList.add('show');clearTimeout(alertTimer);alertTimer=setTimeout(()=>$('#battle-message').classList.remove('show'),5500);}
function selected(){return [...selection].map(id=>world.byId(id)).filter(entity=>world.canSee(0,entity));}
function select(ids,append=false,toggle=false) {
  closeWheel()
  if (!append || selected().some(e => e.kind !== 'unit' || e.team !== 0)) selection.clear()
  for (const id of ids) {
    if (toggle && selection.has(id)) selection.delete(id)
    else selection.add(id)
  }
  sameType = null
  if (!append || mode?.kind !== 'add') cancelMode()
  updateUI(true)
}
function ensureStarted(){if(!started){toast('先点击“开始作战”进入战役');return false;}if(world.result){toast('本局已结束，可以重新开始');return false;}return true;}
function focus(e){if(e){renderer.camera.x=e.x;renderer.camera.y=e.y;renderer.clampCamera();}}
function focusHome() {
  closeWheel()
  focus(world.base(0))
  if (!touchUI()) return
  // Leave the two starting cores above the dock, even after a pinch or rotation.
  const r = canvas.getBoundingClientRect(), z = renderer.camera.z
  const controls = $('.view-controls').getBoundingClientRect()
  const dock = r.width < 560 ? controls : $('.command-bar').getBoundingClientRect()
  const right = r.width < 560 ? r.right : controls.left
  const shift = clamp(r.left + r.width/2 + 220*z + 16 - right,0,Math.min(160*z,Math.max(0,r.width/2-98)))
  const lift = clamp(r.top + r.height/2 + 155*z + 24 - dock.top,0,Math.max(0,r.height/2-86))
  renderer.pan(-shift,-lift)
}
function focusCapture(){if(world.capturePoint){focus(world.capturePoint);closeWheel();toast(`中心据点：派部队进入圆环，独占每 ${world.capturePoint.duration} 秒获得 1 个核心`);}}
function captureStatus(point){return point.contested?'双方争夺 · 计时暂停':point.owner===0?'我方独占':point.owner===1?'敌方独占':'无人占领';}
function objectivesUI(){
  const point=world.capturePoint,hud=$('#capture-hud');hud.hidden=!point;$('.battlefield').classList.toggle('has-capture',!!point);if(!point)return;
  const compact = touchUI() && innerWidth < 560
  if(!world.captureKnown(0)){
    hud.dataset.owner='neutral';$('#capture-status').textContent=compact?'待侦察':'视野外 · 待侦察';$('#capture-timer').textContent='--:--';$('#capture-progress').style.width='0%';
    $('#capture-note').textContent=`派兵侦察 · 独占每 ${point.duration} 秒 +1 核心`;
    hud.setAttribute('aria-label','定位中央据点，当前视野外，派兵侦察后查看占领状态；保留选择');return;
  }
  const remaining=Math.max(0,Math.ceil(point.duration-point.progress)),state=captureStatus(point),team=point.contested?'contested':point.owner===0?'friendly':point.owner===1?'hostile':'neutral';
  hud.dataset.owner=team;$('#capture-status').textContent=compact&&point.contested?'双方争夺':state;$('#capture-timer').textContent=fmt(remaining);$('#capture-progress').style.width=`${clamp(point.progress/point.duration,0,1)*100}%`;
  $('#capture-note').textContent=point.contested?'清除敌军后继续当前进度':point.owner==null?`派兵进入 · 每 ${point.duration} 秒 +1 核心`:`${paused&&started?'战役暂停 · ':''}${point.owner===0?'我方':'敌方'}下一核心 · 点击定位`;
  hud.setAttribute('aria-label',`定位中心据点，${state}，${point.owner==null?'派兵独占 '+point.duration+' 秒获得核心':'本轮剩余 '+remaining+' 秒'}；只移动视角，保留选择`);
}
function closeWheel(){wheel=null;$('#command-wheel').hidden=true;field.classList.remove('wheel-open')}

function openWheel(building,held=false){if(!building||building.team!==0||building.kind!=='building'||building.construction||!world.canSee(0,building))return;select([building.id]);wheel={id:building.id,held,items:[],key:''};field.classList.add('wheel-open');updateUI(true);}
function positionWheel(){if(!wheel)return;const b=world.byId(wheel.id);if(!b||!world.canSee(0,b)||!renderer.visible(b.x,b.y,0)){closeWheel();return;}const g=wheelGeometry(renderer.screen(b.x,b.y),renderer.width,renderer.height),el=$('#command-wheel');wheel.geometry=g;el.style.left=g.x+'px';el.style.top=g.y+'px';el.style.width=el.style.height=g.radius*2+'px';}

function setMode(value) {
  if (value) { closeWheel(); clearToast() }
  mode = value
  renderer.placement = null
  $('#confirm-build').hidden = true
  $('#mode-banner').hidden = !mode
  field.classList.toggle('in-mode', !!mode)
  for (const [id, kind] of [['attack-btn','attack'], ['waypoints-btn','waypoints'], ['box-btn','box'], ['add-btn','add']]) {
    const active = mode?.kind === kind
    $('#'+id).classList.toggle('active', active)
    $('#'+id).setAttribute('aria-pressed', String(active))
  }
  canvas.style.cursor = mode ? 'crosshair' : 'default'
  $('#cancel-mode').textContent = mode?.kind === 'waypoints' ? '结束追加' : mode?.kind === 'add' ? '完成' : '取消'
  $('#deselect-btn i').textContent = mode ? '取消模式' : '取消选择'
  $('#deselect-btn').setAttribute('aria-label', mode ? '取消模式' : '取消选择')
  if (!mode) return
  const touch = touchUI()
  const hints = {
    build: touch ? '点地面预览' : '左键放置 / 右键退出',
    rally: touch ? '点地面设置集结点' : '左键点空地设置集结点 · 右键取消',
    waypoints: touch ? '依次点按追加指令' : '左键依次追加指令 · 右键结束追加',
    attack: touch ? '点目标攻击移动' : '左键攻击移动 · 右键取消',
    box: '拖动框选部队',
    add: '点兵增减 · 拖框加入'
  }
  $('#mode-text').textContent = (mode.kind === 'build' ? BUILDINGS[mode.type].name + ' · ' : '') + hints[mode.kind]
}
function cancelMode(){setMode(null);}
function start(){if(started)return;if(JSON.stringify(readSavedBalance())!==JSON.stringify(activeSavedBalance)||JSON.stringify(readSavedMap())!==JSON.stringify(activeSavedMap))reset();const d=$('#difficulty').value;world.config.difficulty=d;world.nextRaid=d==='easy'?180:d==='hard'?80:120;started=true;paused=false;$('#start-card').hidden=true;renderer.home();alert('先建电场与兵营，再按地图布局探索资源、展开进攻。');world.log(`建议先建电场、兵营并接入核心。${world.capturePoint?`独占据点每 ${world.capturePoint.duration} 秒再得一个核心。`:'本地图未设置占领据点。'}`);persistReport(true);updateUI(true);}
function reset(){resetInput();clearToast();persistReport(true);recorder.dispose();activeSavedBalance=readSavedBalance();activeSavedMap=readSavedMap();world=new World({difficulty:$('#difficulty').value,balance:activeSavedBalance||{},map:activeSavedMap});BUILDINGS=world.buildings;UNITS=world.units;recorder=new MatchRecorder(world);lastReportSave=-Infinity;reportStorageWarning=false;started=false;paused=true;accumulator=0;speed=1;resultShown=false;seenEvent=null;sameType=null;closeWheel();selection.clear();selection.add(world.base(0).id);cancelMode();renderer.home();$('#start-card').hidden=false;$('#result-card').hidden=true;$('#game-speed').value='1';$('#energy-rate').value=world.config.rate;$('#ai-enabled').checked=true;$('#god-mode').checked=false;for(const d of document.querySelectorAll('dialog'))d.close();updateBalanceNotice();updateUI(true);}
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
function selectType() {
  const unit = troops()[0]
  if (!unit) return
  const wholeMap = sameType === unit.type
  const ids = world.all(0,'unit').filter(e => e.type === unit.type && (wholeMap || renderer.visible(e.x,e.y,0))).map(e => e.id)
  if (ids.length) select(ids)
  sameType = unit.type
  toast(wholeMap ? '已选择全地图同类单位' : ids.length ? '已选择画面内同类单位，再点一次选择全地图' : '画面内没有同类单位，再点一次选择全地图')
}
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
function troops() { return selected().filter(e => e.team === 0 && e.kind === 'unit') }

function selectionUI() {
  const count = troops().length
  if (!count && ['attack','waypoints'].includes(mode?.kind)) cancelMode()
  field.classList.toggle('has-troops', !!count)
  $('#select-type').hidden = $('#waypoints-btn').hidden = !count
  $('#unit-count').textContent = count
  $('#focus-btn').disabled = !count
  $('#focus-btn').setAttribute('aria-label', '定位所选部队，共 ' + count + ' 个单位')
}

function selectOnScreen(unit, append = false) {
  const ids = world.all(0,'unit').filter(u => u.type === unit.type && renderer.visible(u.x,u.y,0)).map(u => u.id)
  if (ids.length) select(ids,append)
}

function focusTroops() {
  const units = troops()
  if (!units.length) return
  const center = axis => units.reduce((sum, unit) => sum + unit[axis], 0) / units.length
  closeWheel()
  focus({x:center('x'), y:center('y')})
}

function wheelItems(b){
  const items=[];
  if(b.type==='hq')for(const type of ['power','barracks','factory','tower',...technologyTypes]){const d=BUILDINGS[type],job=b.buildJob?.type===type?b.buildJob:null;items.push({kind:'build',type,label:d.name,icon:icons[type],note:`◇${d.cost} ⏱${d.time} ϟ${d.power<0?'+'+-d.power:'−'+d.power}${job?.remaining===0?' ✓':''}`,active:!!job,disabled:!!b.buildJob&&!job});}
  if(['barracks','factory'].includes(b.type)){
    for(const type of productionUnits(b.type)){const d=UNITS[type],unlocked=world.unitUnlocked(0,type);items.push({kind:'produce',type,label:d.name,icon:icons[type],note:`◇${d.cost} ⏱${d.time}${unlocked?'':' ▣×'}`,active:b.productionType===type,disabled:!unlocked});}
    items.push({kind:'rally',label:'集结点',icon:'⚑',note:'⌖'});
  }
  const d=BUILDINGS[b.type];
  if(d.technology){const state=researchState(b);items.push({kind:'research',label:d.technology.name,icon:icons[b.type],note:state.complete?'✓':`◇${d.technology.cost} ⏱${d.technology.time}`,active:!!b.researchJob,disabled:state.complete||!!state.blocked});}
  return items;
}
function wheelUI(){
  if(!wheel)return;const b=world.byId(wheel.id);if(!started||world.result||!b||b.team!==0||!world.canSee(0,b)){closeWheel();return;}
  positionWheel();if(!wheel)return;const el=$('#command-wheel'),g=wheel.geometry,core=world.byId(b.core);el.hidden=false;el.classList.toggle('holding',wheel.held);
  if(!wheel.held||!wheel.items.length){const items=wheelItems(b),key=JSON.stringify(items);if(key!==wheel.key){wheel.items=items;wheel.key=key;$('#wheel-items').innerHTML=items.map((item,index)=>{const p=wheelItemPoint({x:g.radius,y:g.radius,radius:g.radius},index,items.length);return `<button class="wheel-item ${item.active?'active':''}" data-wheel-index="${index}" ${item.disabled?'disabled':''} style="left:${p.x}px;top:${p.y}px" aria-label="${item.label}：${item.note}"><span>${item.icon}</span><strong>${item.label}</strong><small>${item.note}</small></button>`;}).join('');}}
  // Reposition buttons after resizing without replacing a pressed element.
  for(const button of el.querySelectorAll('[data-wheel-index]')){const p=wheelItemPoint({x:g.radius,y:g.radius,radius:g.radius},Number(button.dataset.wheelIndex),wheel.items.length);button.style.left=p.x+'px';button.style.top=p.y+'px';}
  $('#wheel-name').textContent=BUILDINGS[b.type].name;$('#wheel-energy').textContent=core?`◇${core.energy}`:BUILDINGS[b.type].acceptsCore?'◇×':b.type==='power'?`ϟ+${-BUILDINGS[b.type].power}`:'⌖';
  const job = b.buildJob || b.job || b.researchJob, state = buildingWorkState(world,b)
  const ready = b.buildJob?.remaining === 0
  $('#wheel-state').textContent = ready && touchUI() ? '✓ 待放置' : state.symbol + (job?.remaining>0 ? ' '+Math.ceil(job.remaining) : '')
  $('#wheel-hint').textContent = ready ? BUILDINGS[b.buildJob.type].name + '已就绪 · 再点图标放置' : core ? '轮盘内选择 · 越过外圈拉走核心' : '轮盘内选择 · 中心松手不执行'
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
  if(mode?.preview)refreshPlacement()
}
function showResult(){resetInput();persistReport(true);resultShown=true;cancelMode();const win=world.result==='victory';$('#result-card').innerHTML=`<span class="eyebrow">${win?'MISSION ACCOMPLISHED':'MISSION FAILED'}</span><h1>${win?'棱镜，照亮胜利。':'基地已失守。'}</h1><p>${win?'敌方建造厂已摧毁，你取得了棱镜盆地的控制权。':'你的建造厂已被摧毁。尝试提前部署防御塔，并让生产建筑持续工作。'}</p><div class="result-numbers"><span><b>${fmt(world.time)}</b><small>作战用时</small></span><span><b>${world.stats[0].kills}</b><small>摧毁目标</small></span><span><b>${world.stats[0].produced}</b><small>生产部队</small></span></div><button class="primary full" id="play-again">再来一局</button><a class="result-lab" href="lab.html#reports" target="prism-lab" data-open-lab>查看本局图表与事件 →</a>`;$('#result-card').hidden=false;$('#play-again').onclick=reset;}

document.addEventListener('click',event=>{
  const b=event.target.closest('button');if(!b)return;
  if(b.dataset.close){$('#'+b.dataset.close).close();return;}
  if(b.hasAttribute('data-wheel-index')){runWheelItem(Number(b.dataset.wheelIndex));return;}
  if(b.hasAttribute('data-focus-capture')){focusCapture();return;}
  if(b.dataset.core){const c=world.byId(Number(b.dataset.core));if(c){select([c.id]);focus(c);toast('已选择核心：点己方建筑装入，或点地面移动');}return;}

});
$('#command-wheel').addEventListener('click',event=>{if(event.target.id!=='wheel-items'&&event.target.id!=='command-wheel'||!wheel)return;const pick=wheelPick(pos(event),wheel.geometry,wheel.items.length);if(pick.kind==='item')runWheelItem(pick.index);});
$('#command-wheel').addEventListener('contextmenu',event=>{event.preventDefault();cancelField();});
function cancelField(){if(cancelGesture())return;if(wheel){closeWheel();updateUI(true);return;}if(mode){cancelMode();updateUI(true);}else select([]);}
$('#start-btn').onclick=start;$('#pause-btn').onclick=togglePause;$('#cancel-mode').onclick=cancelMode;$('#select-army').onclick=allArmy;$('#attack-btn').onclick=attackMode;$('#stop-btn').onclick=stopSelected;$('#deselect-btn').onclick=cancelField;
$('#home-btn').onclick=focusHome;$('#overview-btn').onclick=()=>{closeWheel();renderer.overview();updateUI(true);};$('#zoom-in').onclick=()=>renderer.zoom(1.2);$('#zoom-out').onclick=()=>renderer.zoom(1/1.2);
for (const kind of ['box','add']) $('#'+kind+'-btn').onclick = () => {
  if (ensureStarted()) setMode(mode?.kind === kind ? null : {kind})
}
$('#focus-btn').onclick = focusTroops
$('#confirm-build').onclick = () => {
  if (mode?.kind === 'build' && mode.preview && ensureStarted()) deploy(mode.preview)
}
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
  else if(result.queued)toast(touchUI()?'已追加后续指令':'已追加后续指令 · Shift 可继续添加');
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
function refreshPlacement() {
  const {type, preview} = mode
  const result = world.placement(0,type,preview.x,preview.y)
  renderer.placement = {...preview, type, ...result, touch:true}
  const inView = renderer.visible(preview.x, preview.y, 0)
  $('#confirm-build').hidden = false
  $('#confirm-build').disabled = !result.ok || !inView
  $('#mode-text').textContent = !inView ? '预览在屏幕外' : result.ok ? BUILDINGS[type].name+' · 拖动微调' : result.reason
}

function deploy(p) {
  const result = world.deployBuilding(0,mode.type,p.x,p.y)
  if (!result.ok) { toast(result.reason); return }
  cancelMode()
  toast('建筑已放置并开始运行')
  updateUI(true)
}

function fieldClick(sx,sy,right=false,shift=false,touch=false,hit=renderer.hit(sx,sy)) {
  if(right){cancelField();return;}
  if(!ensureStarted())return;
  const p=renderer.world(sx,sy)
  if (mode?.kind === 'box' || mode?.kind === 'add') {
    if (hit?.team === 0 && hit.kind === 'unit') {
      const add = mode.kind === 'add'
      select([hit.id],add,add)
    }
    return
  }
  const sel=selected(),action=fieldAction({mode,selection:sel,hit,shift});
  if (action.kind === 'build') {
    if (touch) { mode.preview = p; refreshPlacement() }
    else deploy(p)
    return
  }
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
const touchButtons = '.field-dock button, .mode-banner button, .core-card, .capture-hud, .wheel-item'
const pointers = new Map(), cameraKeys = new Set(), mini = $('#minimap')
let gesture = null, pinch = null, miniPointer = null, hoverPosition = null, holdTimer = null, lastTap = null
let buttonPress = null, lastButtonTouch = -Infinity

function pos(e) {
  const r = canvas.getBoundingClientRect()
  return {x:e.clientX-r.left, y:e.clientY-r.top}
}

function clearHold() {
  clearTimeout(holdTimer)
  renderer.coreHold = renderer.boxHold = null
}

function endGesture() {
  clearHold()
  gesture = null
  renderer.box = renderer.coreDrag = null
  $('#core-drag-status').hidden = true
  canvas.style.cursor = mode ? 'crosshair' : 'default'
}

function cancelGesture() {
  if (!gesture) return false
  const { kind, original, preview } = gesture
  endGesture()
  closeWheel()
  if (kind === 'wheel' || kind === 'core') {
    selection.clear()
    for (const id of original) if (world.canSee(0,world.byId(id))) selection.add(id)
    selectionUI()
  }
  if (kind === 'adjust' && mode?.kind === 'build') {
    mode.preview = preview
    refreshPlacement()
  }
  return true
}

function resetInput() {
  cancelGesture()
  pointerOnWheel = false
  cameraKeys.clear()
  pointers.clear()
  buttonPress = miniPointer = pinch = lastTap = hoverPosition = renderer.hover = renderer.groundHover = null
  if (!mode?.preview) renderer.placement = null
}

function activateBuildingWheel() {
  const g = gesture, b = world.byId(g.buildingCandidate)
  if (!b || !started || world.result) return cancelGesture()
  g.kind = 'wheel'
  g.choice = null
  openWheel(b,true)
  g.wheelEntered = !!wheel && wheelPick(g.last,wheel.geometry,wheel.items.length).kind !== 'outside'
}

function updateHeldWheel(p) {
  positionWheel()
  if (!wheel) return cancelGesture()
  const pick = wheelPick(p,wheel.geometry,wheel.items.length)
  gesture.choice = pick.kind === 'item' ? pick.index : null
  if (pick.kind !== 'outside') gesture.wheelEntered = true
  for (const button of $('#command-wheel').querySelectorAll('[data-wheel-index]')) {
    button.classList.toggle('hovered',Number(button.dataset.wheelIndex) === gesture.choice)
  }
  if (pick.kind === 'outside' && gesture.wheelEntered) {
    const c = world.byId(gesture.coreCandidate)
    if (c && c.dock === gesture.sourceId) activateCoreGesture()
    else $('#wheel-hint').textContent = '此建筑没有可拉走的核心'
  }
}

function activateCoreGesture() {
  const g = gesture, c = world.byId(g.coreCandidate)
  if (!c || !started || world.result || c.dock !== g.sourceId) return cancelGesture()
  g.kind = 'core'
  select([c.id])
  canvas.style.cursor = 'grabbing'
  $('#core-drag-status').hidden = false
  updateCorePreview(g.last,true)
}

function updateCorePreview(p,force=false){
  if(gesture?.kind!=='core')return;
  if(!world.byId(gesture.coreCandidate)||world.result){cancelGesture();return;}
  const previous=renderer.coreDrag,now=performance.now();
  if(!force&&previous&&now-previous.updatedAt<70){previous.pointer=p;return;}
  const r = canvas.getBoundingClientRect()
  const inside = p.x >= 0 && p.y >= 0 && p.x <= renderer.width && p.y <= renderer.height &&
    (!gesture.touch || document.elementFromPoint(r.left+p.x,r.top+p.y) === canvas)
  const point=renderer.world(p.x,p.y),hit=inside?renderer.hit(p.x,p.y,gesture.touch):null;
  const preview=inside?previewCoreDrop(world,gesture.coreCandidate,point,hit):{ok:false,label:'移回战场后松手，或取消调度'};
  renderer.coreDrag={coreId:gesture.coreCandidate,pointer:p,preview,updatedAt:now};
  const core=world.byId(gesture.coreCandidate),text=`核心 ${String(core.serial).padStart(2,'0')} · ${gesture.drag?preview.label:'已抓取 · 拖动调度，原地松开仅选中'} · ${gesture.pointerType==='mouse'?'右键 / Esc':'双指'}取消`;
  const status=$('#core-drag-status');if(status.textContent!==text)status.textContent=text;status.dataset.valid=String(preview.ok);
}

function updateBox(g) {
  const {x,y} = renderer.screen(g.origin.x,g.origin.y)
  const ids = unitsInBox(world.all(0,'unit'),g.origin,renderer.world(g.last.x,g.last.y),g.touch ? 4/renderer.camera.z : 0)
  renderer.box = {x1:x, y1:y, x2:g.last.x, y2:g.last.y, ids, touch:g.touch, add:g.shift || mode?.kind === 'add'}
}

function adjustPreview(g) {
  const p = renderer.world(g.last.x,g.last.y)
  mode.preview = { x:g.preview.x+p.x-g.origin.x, y:g.preview.y+p.y-g.origin.y }
  refreshPlacement()
}

function updateGesture(dt) {
  const g = gesture
  if (!g || !['core','box','adjust'].includes(g.kind)) return
  if (g.drag && (g.touch || g.kind === 'core')) {
    const delta = edgeScroll(g.last,renderer.width,renderer.height)
    if (delta.x || delta.y) {
      renderer.pan(delta.x*320*dt,delta.y*320*dt)
      if (g.kind === 'adjust' && mode?.preview) adjustPreview(g)
    }
  }
  if (g.kind === 'core') updateCorePreview(g.last)
  if (g.kind === 'box' && g.drag && g.touch) updateBox(g)
}
function updateHover(){
  if(!hoverPosition || gesture?.touch || pinch)return;
  const p=hoverPosition,w=renderer.world(p.x,p.y);renderer.hover=renderer.hit(p.x,p.y);renderer.groundHover=w;
  if(mode?.kind==='build'&&!mode.preview){const placement=world.placement(0,mode.type,w.x,w.y);renderer.placement={...w,type:mode.type,...placement};}
  const action=fieldAction({mode,selection:selected(),hit:renderer.hover});
  canvas.style.cursor=['core','pan'].includes(gesture?.kind)?'grabbing':['protected-core','cannot-attack','cannot-collect','cannot-capture'].includes(action.kind)||(action.kind==='dock'&&!BUILDINGS[action.building.type].acceptsCore)?'not-allowed':['build','attack','waypoints','command','rally'].includes(action.kind)?'crosshair':renderer.hover?'pointer':'default';
}
function armHold(g, hit, building, core) {
  const box = !building && !core && g.touch && (!hit || hit.kind === 'unit' && hit.team === 0)
  if (!building && !core && !box) return
  const duration = box ? BOX_HOLD_MS : CORE_HOLD_MS
  const hold = {startedAt:performance.now(), duration}
  if (box) renderer.boxHold = {...hold, ...g.start}
  else renderer.coreHold = {...hold, coreId:core?.id, entityId:hit.id}
  holdTimer = setTimeout(() => {
    if (gesture !== g || g.kind !== 'pending') return
    clearHold()
    lastTap = null
    if (building) activateBuildingWheel()
    else if (core) activateCoreGesture()
    else {
      g.kind = 'box'
      renderer.boxHold = {...g.start, ready:true}
    }
  },duration)
}

function pointerStart(e) {
  e.preventDefault()
  if (e.button === 2 && cancelGesture()) return
  const touch = e.pointerType === 'touch', mouse = e.pointerType === 'mouse'
  if (miniPointer !== null || !e.isPrimary && !pointers.size && touch) return
  const p = pos(e)
  canvas.setPointerCapture(e.pointerId)
  pointers.set(e.pointerId,p)
  if (pointers.size > 1) {
    cancelGesture()
    closeWheel()
    lastTap = null
    pinch = cameraAnchor(pointers,renderer)
    return
  }
  if (touch) {
    hoverPosition = renderer.hover = renderer.groundHover = null
    if (!mode?.preview) renderer.placement = null
  }
  const hit = renderer.hit(p.x,p.y,touch)
  const allowed = started && !world.result && !mode && e.button === 0
  const core = allowed ? coreFromHit(world,hit) : null
  const building = allowed && hit?.team === 0 && hit.kind === 'building' && !hit.construction ? hit : null
  const origin = renderer.world(p.x,p.y), preview = mode?.preview
  const onPreview = touch && preview && Math.hypot(origin.x-preview.x,origin.y-preview.y)*renderer.camera.z <= Math.max(26,BUILDINGS[mode.type].r*renderer.camera.z+8)
  const action = dragAction({mouse, button:e.button, mode:mode?.kind, onPreview, freeCore:core && !building})
  closeWheel()
  gesture = {id:e.pointerId, kind:'pending', start:p, last:p, origin, preview, action, drag:false, touch,
    button:e.button, shift:e.shiftKey, pointerType:e.pointerType, original:[...selection], hitId:hit?.id,
    coreCandidate:core?.id, buildingCandidate:building?.id, sourceId:core?.dock}
  if (allowed) armHold(gesture,hit,building,core)
}

canvas.addEventListener('contextmenu',e => {
  e.preventDefault()
  if (gesture?.button === 0 && !gesture.touch && e.button === 2) cancelGesture()
})
canvas.addEventListener('pointerdown',pointerStart)
// The second finger can land on the HUD or a wheel that appeared under it.
document.addEventListener('pointerdown',e => {
  if (e.pointerType !== 'touch') { lastTap = null; return }
  if (!touchUI()) {
    document.documentElement.classList.add('touch-ui')
    renderer.resize()
  }
  buttonPress = null
  if (e.target === canvas) return
  lastTap = null
  if (pointers.size || miniPointer !== null) {
    e.preventDefault()
    e.stopPropagation()
    if (pointers.size) pointerStart(e)
    return
  }
  const button = e.target.closest(touchButtons)
  if (!button) return
  lastButtonTouch = performance.now()
  if (e.isPrimary && !button.disabled) buttonPress = {button,id:e.pointerId,x:e.clientX,y:e.clientY}
},true)

// Chrome can discard the synthetic click just after a fling. Commit one
// stationary touch on release and leave mouse, keyboard and AT clicks native.
document.addEventListener('pointermove',e => {
  const b = buttonPress
  if (b?.id === e.pointerId && Math.hypot(e.clientX-b.x,e.clientY-b.y) > TAP_SLOP) buttonPress = null
},true)
document.addEventListener('pointercancel',() => { buttonPress = null },true)
document.addEventListener('pointerup',e => {
  const b = buttonPress
  if (b?.id !== e.pointerId) return
  buttonPress = null
  lastButtonTouch = performance.now()
  if (Math.hypot(e.clientX-b.x,e.clientY-b.y) <= TAP_SLOP &&
      b.button.contains(document.elementFromPoint(e.clientX,e.clientY))) b.button.click()
},true)
field.addEventListener('click',e => {
  if (!e.isTrusted || !e.detail || performance.now()-lastButtonTouch > 500) return
  if (e.pointerType && e.pointerType !== 'touch') return
  if (!e.target.closest(touchButtons)) return
  e.stopPropagation()
  e.preventDefault()
},true)
function movePointer(g, p) {
  const wasDragging = g.drag, from = wasDragging ? g.last : g.start
  g.last = p
  if (!wasDragging) {
    if (Math.hypot(p.x-g.start.x,p.y-g.start.y) <= (g.touch ? TAP_SLOP : 5)) return
    g.drag = true
    clearHold()
    lastTap = null
    if (g.kind === 'pending') {
      if (g.action === 'core') return activateCoreGesture()
      g.kind = g.action
    }
  }
  if (g.kind === 'wheel') updateHeldWheel(p)
  else if (g.kind === 'core') updateCorePreview(p)
  else if (g.kind === 'box') updateBox(g)
  else if (g.kind === 'adjust' && mode?.preview) adjustPreview(g)
  else if (g.kind === 'pan') renderer.pan(p.x-from.x,p.y-from.y)
}

canvas.addEventListener('pointermove',e => {
  if ((e.buttons & 2) && gesture?.button === 0) { cancelGesture(); return }
  const p = pos(e)
  if (e.pointerType === 'mouse') { hoverPosition = p; updateHover() }
  if (!pointers.has(e.pointerId)) return
  pointers.set(e.pointerId,p)
  if (pinch) panZoom(pointers,pinch,renderer)
  else if (gesture?.id === e.pointerId) movePointer(gesture,p)
})

function finishTap(g) {
  if (g.button === 1) return
  if (!g.touch) return fieldClick(g.last.x,g.last.y,g.button === 2,g.shift)
  // A moving unit can leave the fingertip before release. Never retarget
  // a tap to another unit or an unseen enemy during that gap.
  const hit = world.byId(g.hitId), p = g.start
  if (g.hitId != null && (!world.canSee(0,hit) || hit.dock)) { lastTap = null; return }
  const tap = !mode && hit?.team === 0 && hit.kind === 'unit' ? {...p, id:hit.id, time:performance.now()} : null
  if (tap && doubleTap(lastTap,tap)) {
    lastTap = null
    selectOnScreen(hit)
    return
  }
  lastTap = tap
  fieldClick(p.x,p.y,false,g.shift,true,hit || null)
}

function finishWheel(g) {
  if (!wheel) return
  wheel.held = false
  for (const b of $('#command-wheel').querySelectorAll('.hovered')) b.classList.remove('hovered')
  if (g.choice != null) runWheelItem(g.choice)
  else if (wheelPick(g.last,wheel.geometry,wheel.items.length).kind === 'outside') closeWheel()
}

function finishCore(g) {
  if (!g.drag) return
  updateCorePreview(g.last,true)
  const {preview, coreId} = renderer.coreDrag || {}
  if (!preview?.ok) { cancelGesture(); toast(preview?.label || '调度已取消') }
  else if (preview.kind === 'dock') assignCore(coreId,preview.buildingId)
  else if (preview.kind === 'move') issueCommand([coreId],preview.point,null,false,false)
}

function finishBox(g) {
  if (!started || world.result) return
  if (!g.drag) {
    const hit = world.byId(g.hitId)
    if (hit?.team === 0 && hit.kind === 'unit') select([hit.id])
    return
  }
  const {ids,add} = renderer.box
  if (!ids.length && g.touch) { toast('未框到己方部队'); return }
  select(ids,add)
}

function pointerEnd(e,cancelled=false) {
  if (!pointers.delete(e.pointerId)) return
  if (pinch) {
    pinch = cameraAnchor(pointers,renderer)
    return
  }
  const g = gesture
  if (g?.id !== e.pointerId) return
  if (cancelled) cancelGesture()
  else {
    // Some WebViews coalesce the final movement into pointerup.
    movePointer(g,pos(e))
    if (gesture !== g) return
    if (g.kind === 'pending') { gesture = null; finishTap(g) }
    else if (g.kind === 'wheel') finishWheel(g)
    else if (g.kind === 'core') finishCore(g)
    else if (g.kind === 'box') finishBox(g)
    endGesture()
  }
  updateHover()
  updateUI(true)
}

canvas.addEventListener('pointerup',e => pointerEnd(e))
for (const event of ['pointercancel','lostpointercapture']) canvas.addEventListener(event,e => pointerEnd(e,true))
canvas.addEventListener('wheel',e => {
  e.preventDefault()
  const p = pos(e)
  renderer.zoom(Math.exp(-e.deltaY*.0014),p.x,p.y)
},{passive:false})
canvas.addEventListener('pointerleave',() => {
  hoverPosition = renderer.hover = renderer.groundHover = null
  if (!gesture && !mode?.preview) renderer.placement = null
})
canvas.addEventListener('dblclick',e => {
  if (e.sourceCapabilities?.firesTouchEvents || !started || mode || e.button !== 0) return
  const p = pos(e), hit = renderer.hit(p.x,p.y)
  if (hit?.team === 0 && hit.kind === 'unit') selectOnScreen(hit,e.shiftKey)
  else if (hit?.team === 0 && ['barracks','factory'].includes(hit.type)) showProduction(hit.id)
})

function moveMini(e) {
  if (miniPointer !== e.pointerId) return
  const r = mini.getBoundingClientRect()
  focus({x:(e.clientX-r.left)/r.width*MAP.w, y:(e.clientY-r.top)/r.height*MAP.h})
}
mini.addEventListener('contextmenu',e => e.preventDefault())
mini.addEventListener('pointerdown',e => {
  e.preventDefault()
  if (e.button === 2) { cancelField(); return }
  if (e.button !== 0 || !e.isPrimary || pointers.size) return
  closeWheel()
  miniPointer = e.pointerId
  mini.setPointerCapture(miniPointer)
  moveMini(e)
})
mini.addEventListener('pointermove',moveMini)
for (const event of ['pointerup','pointercancel','lostpointercapture']) mini.addEventListener(event,e => {
  if (e.type === 'pointerup') moveMini(e)
  if (miniPointer === e.pointerId) miniPointer = null
})

document.addEventListener('keydown',e=>{if(/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)||document.querySelector('dialog[open]'))return;const k=e.key.toLowerCase();if(['arrowup','arrowdown','arrowleft','arrowright'].includes(k)){e.preventDefault();cameraKeys.add(k);return;}if(e.repeat||e.ctrlKey||e.metaKey||e.altKey)return;if(k==='escape'){if(!cancelGesture()){if(wheel){closeWheel();}else cancelMode();updateUI(true);}return;}if(gesture||pinch)return;if(k===' '){e.preventDefault();togglePause();return;}if(k==='f')allArmy();if(k==='a')attackMode();if(k==='s')stopSelected();if(k==='h')$('#home-btn').click();if(k==='c')focusCapture();if(k==='+'||k==='=')renderer.zoom(1.15);if(k==='-')renderer.zoom(1/1.15);});
document.addEventListener('keyup',e=>cameraKeys.delete(e.key.toLowerCase()));
window.addEventListener('blur',() => { resetInput(); closeWheel() })
document.addEventListener('visibilitychange',() => {
  if (!document.hidden) return
  resetInput()
  closeWheel()
  if (started && !world.result) { paused = true; accumulator = 0 }
  persistReport(true)
})
window.addEventListener('pagehide',()=>persistReport(true));
window.addEventListener('storage',event=>{if([BALANCE_KEY,MAP_KEY,null].includes(event.key)){updateBalanceNotice();toast('实验室配置已更新，下局开始时应用。');}});
window.addEventListener('focus',updateBalanceNotice);
document.addEventListener('click',event=>{if(event.target.closest('#open-lab,[data-open-lab]')){if(started)paused=true;persistReport(true);updateUI(true);}});
$('#export-report').onclick=()=>{if(!started){toast('请先开始一局作战以记录图表。');return;}const report=recorder.toJSON(world);downloadJSON(report,`prism-match-${report.matchId}.json`);toast('已导出本局历史、配置和调试标记');};
window.addEventListener('resize',() => { resetInput(); positionWheel() })

if(document.modelContext?.registerTool){const lifetime=new AbortController();const definitions=[{name:'read_battle_state',title:'读取战场状态',description:'Read the local RTS simulation, individual core energy, power and selected units.',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,untrustedContentHint:false},execute:()=>({...world.snapshot(),paused,speed,selection:[...selection]})},{name:'set_battle_paused',title:'暂停或继续战斗',description:'Pause or resume the already started local battle, using the same control as the pause button.',inputSchema:{type:'object',properties:{paused:{type:'boolean'}},required:['paused'],additionalProperties:false},annotations:{readOnlyHint:false,untrustedContentHint:false},execute:input=>{if(typeof input?.paused!=='boolean')throw new Error('paused must be boolean');if(!started||world.result)throw new Error('No active battle');paused=input.paused;updateUI(true);return{paused};}}];for(const d of definitions){try{Promise.resolve(document.modelContext.registerTool(d,{signal:lifetime.signal})).catch(()=>{});}catch{}}window.addEventListener('pagehide',()=>lifetime.abort(),{once:true});}
let previous=performance.now();
function frame(now){const dt=Math.min(.1,(now-previous)/1000);previous=now;if(cameraKeys.size&&!document.querySelector('dialog[open]')){const dx=Number(cameraKeys.has('arrowleft'))-Number(cameraKeys.has('arrowright')),dy=Number(cameraKeys.has('arrowup'))-Number(cameraKeys.has('arrowdown')),length=Math.hypot(dx,dy)||1;renderer.pan(dx/length*520*dt,dy/length*520*dt);}if(started&&!paused&&!world.result){accumulator+=dt*speed;let steps=0;while(accumulator>=1/30&&steps++<16){world.update(1/30);recorder.update(world);accumulator-=1/30;}}persistReport();positionWheel();updateGesture(dt);updateHover();renderer.draw(dt);if(now-lastUI>160){updateUI();lastUI=now;}requestAnimationFrame(frame);}
$('#energy-rate').value=world.config.rate;updateBalanceNotice();updateUI(true);requestAnimationFrame(frame);
