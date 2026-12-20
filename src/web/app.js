import * as THREE from './three.module.min.js';
import {parseDff,parseBsp} from './rw.js';
import {makeTexture,textureBytes} from './textures.js';
import {matchingBsp,readWorldConfig,readField,terrainMesh,waterMesh} from './world.js';
import {readFieldAtmosphere} from './atmosphere.js';
import {makeOverview} from './overview.js';
import {disposeTexture,release,resourceLeases,sharedModel,viewport} from './viewport.js';
import {resourceCache} from './cache.js';
import {createWalker,measureWalkerModel,sampleTerrainSector} from './walk.js';
import {makeMeshNavigation,makeTerrainNavigation} from './mesh-walk.js';
import {createMapProject,downloadFile,mapTools,placementId,placementVisible,readLayerVisibility} from './map-tools.js';
import {collectRdfSpawns} from './spawns.js';
import {animationCandidates,cloneAnimation,matchingAnimations,readHAnim} from './animation.js';
import {applyFaceLayer,readFaceLayers,transformationFace} from './faces.js';
import {shapeYoungPlayer,withYoungMajin,youngPlayerLabel} from './player-models.js';
import {createAnimationPanel} from './animation-panel.js';
import {bindUvAnimations,findObjectUvFile,readUvDictionary} from './uv-animation.js';
import {makeEffectScene} from './effect-scene.js';
import {equipmentSetup} from './equipment.js';
import {setupAssetTest} from './asset-test.js';
import {applyMaterialEdits,setupMaterialEditor} from './material-editor.js';
import {bindLabel,bindText,importWarning,initLanguage,number,setLanguage,t} from './i18n.js';

const $=id=>document.getElementById(id);
const settings=await get('api/preferences').then(response=>response.json()).catch(()=>({}));
initLanguage(settings.language);
$('root').value=settings.root??'';
const groups=[
  ['all','Wszystkie'],['items','Przedmioty'],['quest','Przedmioty questowe'],['players','Postacie'],['mobs','Moby'],['npcs','NPC'],
  ['objects','Budynki i obiekty'],['map','Mapa 3D'],['effects','Efekty 3D'],['vehicles','Pojazdy'],['characters','Inne postacie'],['other','Pozostałe']
];
const walkerGroups=groups.filter(([key])=>key!=='all'&&key!=='map');
const actorGroups=new Set(['players','characters','npcs','mobs']);
const entriesPerPage=90;
const state={group:'all',page:0,entries:[],results:[],data:[],playerShapes:{},uvFiles:new Map(),selected:null,request:0,scanning:false,map:null,fly:false,walking:false,walkRequest:null,
  avatar:null,avatarRequest:null,avatarFlight:false,previewModel:null,gearRequest:null,dressedWalker:null,
  walkerModels:[],preparedWalker:null,randomRequest:null,exportItem:null,exportJob:null,importedModel:null,effectLoad:null,effectBounds:null};
const assetURL=(id,texture)=>'api/asset/'+id+(texture?'?texture='+encodeURIComponent(texture):'');
let diagnosticWrites=Promise.resolve();
let view;
try{
  view=viewport($('stage'));
  const graphics=view.software?'Programowo: {0}':'Grafika: {0}';
  const graphicsLabel=()=>t(graphics,t(view.gpuName));
  bindText($('gpu'),graphicsLabel);
  bindLabel($('gpu'),'title',graphicsLabel);
  diagnose('grafika',$('gpu').textContent);
}
catch(error){
  showMessage('Nie udało się uruchomić WebGL',error.message);
  diagnose('grafika','Błąd WebGL · '+error.message);
}
const toolsPanel=mapTools({getMap:()=>state.map,view,refresh:refreshMapLayers,goTo:goToPoint,importSpawns});
const animationPanel=createAnimationPanel(view,item=>get(assetURL(item.id)).then(response=>response.arrayBuffer()),status);
const studio=equipmentSetup({entries:()=>state.entries,chooseBody:select,
  selectWalker(item){state.dressedWalker=item.path;chooseWalker(item);},
  loadModel:loadTexturedModel,loadAura:loadEffectScene,onUpdate:updatePreviewOutfit});
const materialEditor=setupMaterialEditor(view);
const readAsset=(item,signal)=>get(assetURL(item.id),{signal}).then(response=>response.arrayBuffer());
const assetTest=setupAssetTest({
  catalog:()=>({entries:state.entries,data:state.data,uvFiles:state.uvFiles,root:$('root').value}),
  read:readAsset,
  fields:(world,signal)=>get('api/fields/'+encodeURIComponent(world),{signal}).then(response=>response.json()),
  texture:(item,name,signal)=>get(assetURL(item.id,name),{signal}),
  attachTextures:(model,item,signal)=>attachTextures(model,item,signal,false,undefined,true),
  attachLightMaps:attachBspLightMaps,
  loadEffect:(item,signal)=>loadEffectScene(item,signal,{testing:true,screenEffects:true})
});

function showMessage(title,body='') {
  $('message').hidden=false;
  bindText($('message').firstElementChild,title);
  bindText($('message').lastElementChild,body);
}
function status(text,...args){bindText($('status'),text,...args);}
function stem(name){return name.toLowerCase().replace(/\.[a-z0-9]+$/,'');}

async function get(url,options) {
  const response=await fetch(url,options);
  if(!response.ok)throw new Error((await response.text()).trim()||'Nie udało się odczytać danych.');
  return response;
}
async function post(url,data) {
  return get(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data??{})});
}

$('language').addEventListener('change',async event=>{
  const select=event.currentTarget;
  const previous=document.documentElement.lang;
  const language=select.value;
  select.disabled=true;
  try{
    await get('api/preferences',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({language})});
    setLanguage(language);
  }catch(error){
    select.value=previous;
    status(error.message);
  }finally{select.disabled=false;}
});

function diagnose(kind,detail){
  diagnosticWrites=diagnosticWrites.then(()=>post('api/diagnostics',{kind,detail:detail.slice(0,800)})).catch(()=>{});
}

$('save-log').addEventListener('click',async ()=>{
  $('save-log').disabled=true;
  try{
    await diagnosticWrites;
    const data=await get('api/diagnostics').then(response=>response.blob());
    const date=new Date().toISOString().slice(0,19).replace(/:/g,'-');
    downloadFile(data,'DBO_Viewer_log_'+date+'.txt');
  }catch(error){status(()=>t('Nie udało się zapisać logu · {0}',t(error.message)));}
  finally{$('save-log').disabled=false;}
});

function renderCategories(){
  const counts=new Map();
  for(const item of state.entries)counts.set(item.group,(counts.get(item.group)??0)+1);
  $('categories').replaceChildren();
  for(const [key,label] of groups){
    if(['characters','other','quest','effects'].includes(key)&&!counts.get(key))continue;
    const button=document.createElement('button');
    button.type='button';
    button.setAttribute('aria-pressed',String(key===state.group));
    const small=document.createElement('small');
    bindText(small,()=>number(key==='all'?state.entries.length:counts.get(key)??0));
    const caption=document.createElement('span');
    bindText(caption,label);
    button.replaceChildren(caption,small);
    button.addEventListener('click',()=>{state.group=key;renderCategories();filterItems();});
    $('categories').append(button);
  }
}

function assetCaption(item){
  const form=youngPlayerLabel(item);
  return form?t(form):item.name;
}

function matchesSearch(item,query){
  return !query||item.name.toLowerCase().includes(query)||item.path.toLowerCase().includes(query)||
    assetCaption(item).toLowerCase().includes(query)||
    Boolean(youngPlayerLabel(item)&&/^(dziec|dzieci|dziecko|child|children|młoda postać|mloda postac)$/.test(query));
}

function filterItems(){
  const query=$('search').value.toLowerCase().trim();
  state.results=state.entries.filter(item=>(state.group==='all'||item.group===state.group)&&
    matchesSearch(item,query));
  state.page=0;
  renderItems();
}

function updateAssetNavigation(){
  const index=state.results.indexOf(state.selected);
  const unavailable=!view||state.scanning;
  $('asset-prev').disabled=unavailable||index<=0;
  $('asset-next').disabled=unavailable||state.results.length===0||index>=state.results.length-1;
}

function stepAsset(direction){
  if(!view||state.scanning)return false;
  const index=state.results.indexOf(state.selected);
  const next=index>=0?index+direction:direction>0?state.page*entriesPerPage:-1;
  const item=state.results[next];
  if(!item)return false;
  void select(item);
  return true;
}

function renderItems(resetScroll=true){
  const entries=state.results;
  const pages=Math.max(1,Math.ceil(entries.length/entriesPerPage));
  state.page=Math.min(state.page,pages-1);
  bindText($('count'),()=>t('{0} wyników',number(entries.length)));
  $('page').textContent=(state.page+1)+' / '+pages;
  $('prev').disabled=state.page===0;
  $('next').disabled=state.page+1>=pages;
  const list=$('items'),oldScroll=list.scrollTop,fragment=document.createDocumentFragment();
  for(const item of entries.slice(state.page*entriesPerPage,(state.page+1)*entriesPerPage)){
    const row=document.createElement('button');
    row.className='item';
    row.type='button';
    row.setAttribute('aria-pressed',String(item===state.selected));
    row.title=item.originalPath??item.path;
    const label=document.createElement('span'),path=document.createElement('small');
    bindText(label,()=>assetCaption(item));
    path.textContent=item.originalPath??item.path;
    row.append(label,path);
    row.addEventListener('click',()=>select(item));
    fragment.append(row);
  }
  if(!entries.length){
    const empty=document.createElement('p');
    empty.className='empty';
    bindText(empty,state.entries.length?'Brak wyników w tej kategorii.':'Katalog pojawi się po wczytaniu folderu.');
    fragment.append(empty);
  }
  list.replaceChildren(fragment);
  list.scrollTop=resetScroll?0:oldScroll;
  updateAssetNavigation();
}

function stopMap(){
  animationPanel.stop();
  state.effectLoad?.abort();
  state.effectLoad=null;
  state.effectBounds=null;
  state.exportJob?.abort();
  state.exportJob=null;
  state.exportItem=null;
  state.importedModel=null;
  materialEditor.setModel(null);
  $('export-model').hidden=true;
  $('export-format').hidden=true;
  studio.setEntry(null);
  state.gearRequest?.abort();
  state.gearRequest=null;
  state.previewModel=null;
  const map=state.map;
  state.map=null;
  toolsPanel.show(false);
  view?.onCamera(null);
  view?.setAtmosphere(null);
  map?.controller?.abort();
  map?.textureCache?.close();
  map?.modelCache?.close();
  for(const texture of map?.skyTextures?.values()??[]){
    void texture.then(value=>{if(value)disposeTexture(value);});
  }
  state.fly=false;
  resetWalk();
  cancelWalkerRandom();
  discardPreparedWalker();
  $('walk').hidden=true;
  $('walker-controls').hidden=true;
  $('walker-filters').open=false;
  $('walk').disabled=false;
  bindText($('walk'),'Spacer');
  $('camera').hidden=true;
  $('field-jump').hidden=true;
  bindText($('fit'),'Dopasuj');
  bindText($('camera'),'Lot kamery');
  bindText($('help'),'Przeciągnij, aby obracać · Kółko myszy przybliża');
  view?.setMode('orbit');
  view?.setGrid($('grid').getAttribute('aria-pressed')==='true');
}

let faceLayers=Promise.resolve(new Map());
function parseActorModel(buffer,item,options){
  return shapeYoungPlayer(parseDff(buffer,options),item,state.playerShapes);
}
async function attachTextures(group,item,signal,gpuDDS=view?.compressedDDS,localTextures,inspectAlpha=false){
  const textures=new Map();
  const textureErrors=new Map();
  const materials=new Set();
  group.traverse(object=>{
    if(object.isMesh)for(const material of [object.material].flat())materials.add(material);
  });
  async function load(name){
    if(!textures.has(name)){
      const local=localTextures?.get(stem(name));
      const response=local?Promise.resolve(new Response(local,{headers:{'X-Asset-Name':local.name.match(/\.[^.]+$/)?.[0].toLowerCase()??''}})):
        item?get(assetURL(item.id,name),{signal}):Promise.resolve(null);
      textures.set(name,response.then(r=>r?makeTexture(r,gpuDDS,inspectAlpha):null).catch(error=>{
        if(inspectAlpha&&!signal?.aborted)textureErrors.set(name,error.message);
        return null;
      }));
    }
    return textures.get(name);
  }
  const layers=await faceLayers;
  let applied=0,missing=0,corrected=0;
  const missingNames=new Set();
  const missingOverlays=new Set();
  await Promise.all([...materials].map(async material=>{
    const name=material.userData.textureName;
    if(!name)return;
    // Older Namek child DFFs name the adult skin. The default item table
    // provides the matching child skin and face for these same UVs.
    const childSkin=/\/a_nch_n_o_s\d+\.dff$/i.test(item?.path??'')?
      name.replace(/^a_nam_ad_fskin/i,'A_NAM_CH_FSKIN'):name;
    const childOverlay=childSkin!==name?layers.get(childSkin.toLowerCase()):null;
    const texture=(childOverlay?await load(childSkin):null)??await load(name);
    if(!texture){missing++;missingNames.add(name);return;}
    texture.name ||= name;
    material.map=texture;
    if(item?.group==='effects'||stem(name)==='n_get_glass'){
      material.transparent ||= texture.userData.hasAlpha;
      material.depthWrite=!material.transparent;
    }else material.alphaTest=texture.userData.hasAlpha ? .38 : 0;
    const overlayName=childOverlay??transformationFace(item?.path,name)??layers.get(name.toLowerCase());
    if(overlayName){
      const overlay=await load(overlayName);
      if(overlay)applyFaceLayer(material,overlay);
      else missingOverlays.add(overlayName);
    }
    material.needsUpdate=true;
    applied++;
    if(material.userData.blackPrelight)corrected++;
  }));
  return {applied,missing,corrected,missingNames,missingOverlays,textureErrors};
}

async function attachBspLightMaps(group,item,signal){
  const maps=new Map();
  const missing=new Set();
  await Promise.all(group.children.map(async sector=>{
    const name=sector.userData.lightMapName;
    if(!name)return;
    if(!maps.has(name))maps.set(name,get(assetURL(item.id)+'?lightmap='+encodeURIComponent(name),{signal})
      .then(response=>makeTexture(response,view?.compressedDDS))
      .then(texture=>{
        texture.channel=1;
        texture.wrapS=texture.wrapT=THREE.ClampToEdgeWrapping;
        return texture;
      }).catch(()=>null));
    const texture=await maps.get(name);
    if(!texture){missing.add(name);return;}
    for(const material of sector.material){
      material.lightMap=texture;
      material.needsUpdate=true;
    }
  }));
  return {applied:maps.size-missing.size,total:maps.size,missing};
}

function logModelMaterials(item,{applied,missing,corrected,missingNames,missingOverlays}){
  if(!corrected&&!missing&&!missingOverlays.size)return;
  const detail=[item.path,'materiały z teksturą '+applied+'/'+(applied+missing)];
  if(corrected)detail.push('czarny kolor wierzchołków usunięty z '+corrected+' materiałów');
  if(missing)detail.push('brakujące tekstury: '+[...missingNames].sort().join(', '));
  if(missingOverlays.size)detail.push('brakujące nakładki twarzy: '+[...missingOverlays].sort().join(', '));
  diagnose('materiały modelu',detail.join(' · '));
}
async function loadTexturedModel(item,signal,animation=false,gpuDDS=view.compressedDDS){
  const buffer=await get(assetURL(item.id),{signal}).then(response=>response.arrayBuffer());
  const model=parseActorModel(buffer,item,{animation});
  model.textureInfo=await attachTextures(model,item,signal,gpuDDS);
  return model;
}

async function updatePreviewOutfit(){
  const model=state.previewModel;
  if(!model)return;
  state.gearRequest?.abort();
  const controller=new AbortController();
  state.gearRequest=controller;
  const mounted=Boolean(model.equipment?.vehicle);
  const report=await studio.apply(model,controller.signal,undefined,{preview:true});
  if(controller.signal.aborted)return;
  view.applyWire(model);
  if(mounted!==Boolean(model.equipment?.vehicle)){
    if(model.equipment.vehicle&&!animationPanel.ride())report.push(['Pojazd','Brak animacji siedzenia dla tej postaci.']);
    view.fit(model);
  }
  studio.message(()=>report.map(([label,detail])=>t(label)+' · '+t(detail)).join(' · '));
}

async function openModel(item,request){
  const data=await get(assetURL(item.id)).then(r=>r.arrayBuffer());
  if(request!==state.request)return;
  const bsp=item.group==='map'&&item.path.toLowerCase().endsWith('.bsp');
  const effect=item.group==='effects';
  const object=bsp?parseBsp(data):parseActorModel(data,item,{animation:true,effect,showFrames:true});
  const frameCount=object.userData.referenceFrames;
  object.userData.playerPreview=item.group==='players'&&!frameCount;
  const [textureInfo,lighting]=await Promise.all([
    attachTextures(object,item),
    bsp?attachBspLightMaps(object,item):null
  ]);
  let uv=null;
  if(effect&&request===state.request){
    const path=item.path.toLowerCase().replace(/\.dff$/,'.uva');
    const file=state.data.find(entry=>entry.group==='uv-animation'&&entry.path.toLowerCase()===path);
    if(file)try{
      const buffer=await get(assetURL(file.id)).then(response=>response.arrayBuffer());
      if(request===state.request)uv=bindUvAnimations(object,readUvDictionary(buffer),file.name);
    }catch(error){
      if(request===state.request)diagnose('błąd podglądu',file.path+' · '+error.message);
    }
  }
  if(request!==state.request){release(object);return;}
  logModelMaterials(item,textureInfo);
  view.setSubject(object);
  if(bsp){
    if(lighting.total){
      const missing=lighting.missing.size?' · brak: '+[...lighting.missing].sort().join(', '):'';
      diagnose('mapa BSP',item.path+' · mapy światła '+lighting.applied+'/'+lighting.total+missing);
    }
    state.map={bsp:object};
    $('path').textContent=item.path;
    $('camera').hidden=false;
    $('walk').hidden=false;
    $('walker-controls').hidden=false;
    view.setGrid(false);
    updateNavigation();
  }else if(frameCount){
    animationPanel.show(object,item,state.data);
    diagnose('węzły DFF',item.path+' · '+frameCount+' węzłów, brak siatki');
  }else{
    materialEditor.setModel(object);
    animationPanel.show(object,item,state.data,uv);
    state.exportItem=item;
    $('export-model').disabled=false;
    $('export-model').hidden=false;
    $('export-format').disabled=false;
    $('export-format').hidden=false;
    if(actorGroups.has(item.group)){
      state.previewModel=object;
      studio.setEntry(item);
      void updatePreviewOutfit();
    }
  }
  $('message').hidden=true;
  $('fit').disabled=false;
  status(()=>[
    frameCount?t('DFF bez siatki · Węzły: {0}',number(frameCount)):t(bsp?'Świat BSP':effect?'Model efektu DFF':'Model DFF'),
    uv&&t('Animacja tekstur UVA'),
    textureInfo.applied&&t('Tekstury: {0}',textureInfo.applied),
    textureInfo.missing&&t('Brakujące tekstury: {0}',textureInfo.missing),
    lighting?.applied&&t('Mapy światła: {0}/{1}',lighting.applied,lighting.total),
    object.userData.warnings.length&&t('Uwagi do modelu: {0}',object.userData.warnings.length)
  ].filter(Boolean).join(' · '));
}

let effectCatalog=null,effectFiles=new Map();
async function loadEffectScene(item,signal,{testing=false,screenEffects=false}={}){
  const {layers,sounds}=await get(assetURL(item.id),{signal}).then(response=>response.json());
  const definitions=layers??[];
  const folder=item.path.split('#')[0].toLowerCase().split('/').slice(0,-1).join('/')+'/';
  const key=name=>(name??'').replaceAll('\\','/').split('/').at(-1).toLowerCase();
  if(definitions.some(layer=>layer.kind===2)&&effectCatalog!==state.entries){
    effectCatalog=state.entries;
    effectFiles=new Map();
    for(const entry of [...state.entries,...state.data]){
      const name=key(entry.path);
      if(!effectFiles.has(name))effectFiles.set(name,[]);
      effectFiles.get(name).push(entry);
    }
  }
  function find(name){
    const matches=effectFiles.get(key(name));
    return matches?.findLast(entry=>entry.path.toLowerCase().startsWith(folder))??matches?.[0];
  }
  const issues=new Set();
  const substitutes=new Map();
  function issue(path,message){
    if(signal.aborted)return;
    if(testing)issues.add(path+' · '+message);
    else diagnose('błąd podglądu',path+' · '+message);
  }
  const buffers=new Map();
  function read(entry){
    if(!buffers.has(entry.id)){
      buffers.set(entry.id,get(assetURL(entry.id),{signal}).then(response=>response.arrayBuffer()));
    }
    return buffers.get(entry.id);
  }
  const result=await makeEffectScene(definitions,{
    signal,
    screenEffects,
    loadTexture:name=>get(assetURL(item.id,name),{signal}).then(r=>makeTexture(r,view?.compressedDDS)).catch(error=>{
      if(testing)issue(name,error.message);
      throw error;
    }),
    async loadModel(layer){
      let mesh=find(layer.model),substitute=false;
      if(!mesh&&item.name.toLowerCase()==='wrd_cloud_01'&&key(layer.model)==='sb_n_login_cloud_01.dff'){
        mesh=effectFiles.get('d0_patch2_cloud_03.dff')?.find(entry=>entry.path.toLowerCase()==='object/mesh/d0_patch2_cloud_03.dff');
        substitute=Boolean(mesh);
      }
      if(!mesh||!mesh.path.toLowerCase().endsWith('.dff')){
        if(testing&&layer.model)issue(layer.model,'Brak modelu warstwy EFF.');
        return null;
      }
      let model;
      try{
        model=parseDff(await read(mesh),{animation:true,effect:true});
        const {missingNames}=await attachTextures(model,mesh,signal);
        if(testing)for(const name of missingNames)issue(name,'Brak tekstury modelu EFF.');
        const anm=substitute?find('d0_patch2_cloud_03.anm'):layer.animation&&find(layer.animation);
        const uva=substitute?findObjectUvFile(mesh.path,state.uvFiles):layer.uva&&find(layer.uva);
        let clip=null,uv=null;
        if(anm&&model.animationRig)try{
          clip=readHAnim(await read(anm),model.animationRig.bones,anm.name);
        }catch(error){issue(anm.path,error.message);}
        if(uva)try{
          uv=bindUvAnimations(model,readUvDictionary(await read(uva)),uva.name);
        }catch(error){issue(uva.path,error.message);}
        if(testing&&!substitute&&layer.animation&&!clip)issue(layer.animation,'Brak zgodnej animacji ANM warstwy EFF.');
        if(testing&&!substitute&&layer.uva&&!uv)issue(layer.uva,'Brak zgodnej animacji UVA warstwy EFF.');
        signal.throwIfAborted();
        if(substitute)substitutes.set(layer.model,mesh.path);
        return {model,clip,uv};
      }catch(error){
        if(model)release(model);
        issue(mesh.path,error.message);
        return null;
      }
    }
  });
  return {...result,totalLayers:definitions.length,issues,sounds:sounds??[],substitutes};
}

async function openEffect(item,request){
  const controller=new AbortController(),signal=controller.signal;
  state.effectLoad=controller;
  const result=await loadEffectScene(item,signal,{screenEffects:true});
  if(request!==state.request){release(result.scene);return;}
  if(!result.totalLayers){
    release(result.scene);
    const label=result.sounds.length?'Efekt dźwiękowy EFF':'EFF bez warstw graficznych';
    showMessage(label,()=>result.sounds.length?t('Dźwięki zapisane w EFF: {0}',result.sounds.join(', ')):item.name);
    status(label);
    return;
  }
  if(!result.rendered){
    release(result.scene);
    throw new Error('Brak obsługiwanych warstw EFF z dostępnymi zasobami.');
  }
  state.effectBounds=result.bounds;
  view.setSubject(result.scene,false);
  view.fit(result.previewBounds);
  view.setGrid(false);
  animationPanel.show(result.scene,item,[],{name:item.name,duration:result.duration,update:result.update});
  $('message').hidden=true;
  $('fit').disabled=false;
  status(()=>[
    t('Efekt EFF'),t('Warstwy: {0} / {1}',number(result.rendered),number(result.totalLayers)),
    result.partial&&t('Uproszczone warstwy: {0}',number(result.partial)),
    result.unsupported&&t('Nieobsługiwane warstwy: {0}',number(result.unsupported)),
    result.missing&&t('Warstwy z brakami: {0}',number(result.missing)),
    ...[...result.substitutes].map(([original,path])=>t('Model zastępczy: {0} (brak {1})',path.split('/').at(-1),original))
  ].filter(Boolean).join(' · '));
}

$('export-model').addEventListener('click',async ()=>{
  const item=state.exportItem;
  const sourceModel=state.importedModel;
  if((!item&&!sourceModel)||state.exportJob)return;
  const control=$('export-model'),formatControl=$('export-format'),format=formatControl.value;
  const job=new AbortController(),signal=job.signal;
  const imported=animationPanel.imported();
  const files=item&&format!=='obj'?matchingAnimations(item,state.data):[];
  const edits=materialEditor.snapshot();
  state.exportJob=job;
  control.disabled=formatControl.disabled=true;
  status('Przygotowywanie eksportu…');
  let object;
  try{
    const {makeGlb,glbTextureFiles,exportName}=await import('./model-export.js');
    signal.throwIfAborted();
    object=sourceModel?.object;
    let textureInfo=sourceModel?.textureInfo;
    const report=[];
    if(item){
      const data=await get(assetURL(item.id),{signal}).then(response=>response.arrayBuffer());
      object=parseActorModel(data,item,{animation:true,effect:item.group==='effects'});
      textureInfo=await attachTextures(object,item,signal,false);
      if(actorGroups.has(item.group))report.push(...await studio.apply(object,signal,false,{exporting:true}));
      await applyMaterialEdits(object,edits,signal);
    }
    const base=exportName(stem(item?.path.split('/').at(-1)??sourceModel.name));
    if(format==='obj'){
      const {makeObjFiles}=await import('./model-obj.js');
      const {makeZip}=await import('./zip.js');
      const result=await makeObjFiles(object,base,signal);
      const zip=await makeZip(result.files,signal);
      signal.throwIfAborted();
      const name=base+'_OBJ.zip';
      downloadFile(zip,name);
      status(()=>[t('Wyeksportowano {0}',name),t('Osobne tekstury: {0}',number(result.images)),
        t('Statyczny model OBJ'),textureInfo?.missingNames?.size&&
        t('Brakujące tekstury: {0}',[...textureInfo.missingNames].join(', ')),
        ...report.map(([label,detail])=>t(label)+' · '+t(detail))].filter(Boolean).join(' · '));
      return;
    }
    const animations=[...(sourceModel?.animations??[])];
    let skipped=0;
    if(object.animationRig){
      const bones=object.animationRig.bones;
      const sources=files.filter(file=>file.name.toLowerCase()!==imported?.name.toLowerCase())
        .map(file=>({name:file.name,read:()=>get(assetURL(file.id),{signal}).then(r=>r.arrayBuffer())}));
      if(imported){
        sources.push({name:imported.name,read:()=>imported.arrayBuffer()});
      }
      for(const source of sources){
        signal.throwIfAborted();
        try{
          const clip=readHAnim(await source.read(),bones,source.name);
          const index=animations.findIndex(previous=>previous.name.toLowerCase()===clip.name.toLowerCase());
          if(index>=0)animations[index]=clip;
          else animations.push(clip);
        }
        catch(error){if(signal.aborted)throw error;skipped++;}
      }
    }
    signal.throwIfAborted();
    const {glb,images}=await makeGlb(object,animations);
    signal.throwIfAborted();
    let name=base+'.glb',blob=new Blob([glb],{type:'model/gltf-binary'});
    if(format==='glb-zip'){
      const {makeZip}=await import('./zip.js');
      blob=await makeZip([{name,data:glb},...glbTextureFiles(glb)],signal);
      name=base+'_GLB.zip';
    }
    signal.throwIfAborted();
    downloadFile(blob,name);
    status(()=>[
      t('Wyeksportowano {0}',name),t('Animacje: {0}',number(animations.length)),
      t('Osadzone tekstury: {0}',number(images)),
      format==='glb-zip'&&t('Osobne tekstury: {0}',number(images)),
      skipped&&t('Pominięte klipy: {0}',number(skipped)),
      textureInfo?.missingNames?.size&&t('Brakujące tekstury: {0}',[...textureInfo.missingNames].join(', ')),
      ...report.map(([label,detail])=>t(label)+' · '+t(detail))
    ].filter(Boolean).join(' · '));
  }catch(error){
    if(!signal.aborted)status(()=>t('Błąd eksportu · {0}',t(error.message)));
  }finally{
    if(object&&object!==sourceModel?.object)release(object);
    if(state.exportJob===job){
      state.exportJob=null;
      control.disabled=formatControl.disabled=false;
    }
  }
});

$('import-model').addEventListener('click',()=>$('import-model-files').click());
$('import-model-files').addEventListener('change',async event=>{
  const files=[...event.target.files];
  event.target.value='';
  if(!files.length||!view||state.scanning)return;
  const models=files.filter(file=>/\.(glb|gltf|dff)$/i.test(file.name));
  if(models.length!==1){status('Wybierz jeden model GLB, glTF lub DFF oraz jego pliki dodatkowe.');return;}
  const [file]=models;
  if(files.reduce((sum,entry)=>sum+entry.size,0)>200<<20){status('Pliki importu są zbyt duże.');return;}
  const request=++state.request;
  state.selected=null;
  stopMap();
  view.setSubject(null);
  showMessage('Wczytywanie modelu…',()=>file.name);
  let object;
  try{
    const buffer=await file.arrayBuffer();
    let animations=[],images=0,textureInfo;
    const skipped=[];
    if(/\.(glb|gltf)$/i.test(file.name)){
      const {loadGltf}=await import('./model-import.js');
      ({object,animations,images}=await loadGltf(buffer,/\.glb$/i.test(file.name),files.filter(entry=>entry!==file)));
    }else{
      const source=state.entries.find(item=>item.name.toLowerCase()===file.name.toLowerCase());
      object=parseActorModel(buffer,source,{animation:true,showFrames:true});
      const textures=new Map(files.filter(entry=>/\.(dds|png|jpe?g|bmp)$/i.test(entry.name)).map(entry=>[stem(entry.name),entry]));
      textureInfo=await attachTextures(object,source,null,false,textures);
      images=textureInfo.applied;
      for(const entry of files.filter(entry=>/\.anm$/i.test(entry.name))){
        if(request!==state.request)break;
        try{
          if(!object.animationRig)throw new Error('Model nie ma szkieletu HAnim.');
          animations.push(readHAnim(await entry.arrayBuffer(),object.animationRig.bones,entry.name));
        }catch(error){
          skipped.push(entry.name);
          if(request===state.request)diagnose('animacja importu',entry.name+' · '+error.message);
        }
      }
    }
    if(request!==state.request){release(object);return;}
    const frameCount=object.userData.referenceFrames;
    if(!frameCount)state.importedModel={object,name:file.name,animations,textureInfo};
    bindText($('name'),()=>file.name);
    $('path').textContent=file.name;
    view.setSubject(object);
    if(!frameCount)materialEditor.setModel(object);
    $('fit').disabled=false;
    $('export-model').hidden=Boolean(frameCount);
    $('export-model').disabled=false;
    $('export-format').hidden=Boolean(frameCount);
    $('export-format').disabled=false;
    animationPanel.show(object,{path:file.name,group:'other'},state.data,null,animations);
    $('message').hidden=true;
    status(()=>[frameCount?t('DFF bez siatki · Węzły: {0}',number(frameCount)):t('Tekstury: {0}',number(images)),
      animations.length&&t('Animacje: {0}',number(animations.length)),
      skipped.length&&t('Pominięte pliki ANM: {0}',skipped.join(', ')),textureInfo?.missingNames.size&&
      t('Brakujące tekstury: {0}',[...textureInfo.missingNames].join(', '))].filter(Boolean).join(' · '));
  }catch(error){
    if(object)release(object);
    if(request===state.request)showMessage('Nie udało się wczytać modelu.',error.message);
  }
});

async function select(item) {
  if(state.scanning)return;
  if(!view){showMessage('Podgląd 3D niedostępny','Przeglądarka musi obsługiwać WebGL 2.');return;}
  state.request++;
  const request=state.request;
  state.selected=item;
  diagnose('podgląd',item.path+' · '+item.source);
  bindText($('name'),()=>assetCaption(item));
  $('path').textContent=item.originalPath??item.path;
  $('fit').disabled=true;
  stopMap();
  const index=state.results.indexOf(item),oldPage=state.page;
  if(index>=0)state.page=Math.floor(index/entriesPerPage);
  renderItems(state.page!==oldPage);
  $('items').querySelector('[aria-pressed="true"]')?.scrollIntoView({block:'nearest'});
  view.setSubject(null);
  showMessage('Wczytywanie…',()=>item.name);
  status(()=>t('Odczyt {0}',t(item.source)));
  let source=item;
  try{
    if(item.group==='effects'&&/\.eff#/i.test(item.path)){
      await openEffect(item,request);
      return;
    }
    if(item.group==='map'&&item.path.toLowerCase().endsWith('.gwp')){
      try{
        await openMap(item,request);
        return;
      }catch(error){
        if(request!==state.request)return;
        const bsp=matchingBsp(item,state.entries);
        if(!bsp)throw error;
        stopMap();
        source=bsp;
        diagnose('podgląd',item.path+' → '+bsp.path+' · '+error.message);
        showMessage('Wczytywanie świata BSP…',()=>bsp.name);
      }
    }
    await openModel(source,request);
  }catch(error){
    if(request!==state.request)return;
    diagnose('błąd podglądu',source.path+' · '+error.message);
    const [message,version]=error.message.split(': ',2);
    showMessage('Nie udało się otworzyć podglądu',message==='Nieobsługiwana wersja konfiguracji świata GWP'?
      ()=>t(message)+': '+version:error.message);
    status('Błąd odczytu');
  }
}

function mapStatus(map){
  if(map!==state.map||!map.overview)return;
  view.invalidate();
  status(()=>[
    map.overview.objectsOnly?t('Mapa obiektowa: {0} pól',number(map.overview.centers.size)):
      t('Cała mapa: {0} pól terenu',number(map.overview.terrainFields)),
    map.targets.size&&t('Detale: {0}',map.ready.size),
    map.targets.size&&t('Obiekty: {0} / {1}',map.placements,map.detected),
    map.project.spawns.length&&t('Pozycje NPC i mobów: {0}',map.project.spawns.length),
    (map.errors+map.overview.failures)&&t('Błędy odczytu: {0}',map.errors+map.overview.failures)
  ].filter(Boolean).join(' · '));
}
function updateNavigation(){
  if(!state.walking)view.setMode(state.fly?'fly':'orbit');
  bindText($('walk'),state.walking?'Zakończ spacer':'Spacer');
  $('walk').setAttribute('aria-pressed',String(state.walking));
  $('walk').disabled=Boolean(state.walkRequest);
  bindText($('camera'),state.fly?'Obrót':'Lot kamery');
  bindText($('help'),state.walking?(state.avatarFlight?
    'WASD · Trzymaj Spację, aby się wznieść · Q w dół · 2× Spacja ląduje':
    'WASD · Shift bieg · Spacja skok · 2× Spacja włącza lot'):
    state.fly?'WASD · Q/E góra i dół · Shift szybciej · Przeciągnij, aby patrzeć':
    state.map?.bsp?'Dwuklik wybiera miejsce startu · Kółko myszy przybliża':
    state.map?'Kliknij dwukrotnie teren, aby się zbliżyć · Kółko myszy przybliża':
      'Przeciągnij, aby obracać · Kółko myszy przybliża');
}
function resetWalk(){
  state.walkRequest=null;
  state.walking=false;
  state.avatarRequest?.abort();
  state.avatarRequest=null;
  state.avatarFlight=false;
}
view?.onWalkerFlight(flying=>{
  state.avatarFlight=flying;
  updateNavigation();
});
function walkGround(map,x,z){
  const field=map.ready.get(fieldAt(map.config,{x,z}));
  if(!field)return null;
  for(const sector of field.userData.walkable){
    const sample=sampleTerrainSector(sector,map.config,x,z);
    if(sample)return sample;
  }
  return null;
}
function walkSpawn(map,number,target,heading){
  const field=map.ready.get(number);
  if(!field)return null;
  let spawn=null,best=Infinity;
  const nearbyOffsets=[[3,0],[-3,0],[0,3],[0,-3]];
  const headings=[0,Math.PI/4,-Math.PI/4,Math.PI/2,-Math.PI/2,Math.PI];
  function consider(x,z){
    const sample=walkGround(map,x,z);
    if(!sample||sample.waterDepth>.20)return;
    const nearby=nearbyOffsets.map(([dx,dz])=>walkGround(map,x+dx,z+dz));
    if(nearby.some(ground=>!ground||ground.waterDepth>.5||Math.abs(ground.height-sample.height)>1.45))return;
    const terrainScore=nearby.reduce((sum,ground)=>sum+Math.abs(ground.height-sample.height),0)*10;
    const distance=Math.hypot(x-target.x,z-target.z);
    if(distance+terrainScore>=best)return;
    for(const angle of headings){
      const yaw=heading+angle,dx=Math.sin(yaw),dz=Math.cos(yaw);
      const ahead=walkGround(map,x+dx*4,z+dz*4);
      if(!ahead||ahead.waterDepth>.9||Math.abs(ahead.height-sample.height)>2.7)continue;
      const behind=walkGround(map,x-dx*9,z-dz*9);
      const nearView=walkGround(map,x+dx*12,z+dz*12);
      const heightPenalty=6*Math.max(0,(behind?.height??sample.height)-sample.height-1)+
        4*Math.max(0,(nearView?.height??sample.height)-sample.height-1);
      const score=distance+terrainScore+heightPenalty+Math.abs(angle)*1.5;
      if(score>=best)continue;
      best=score;
      spawn={point:new THREE.Vector3(x,sample.height,z),yaw};
    }
  }
  if(fieldAt(map.config,target)===number)consider(target.x,target.z);
  const step=Math.max(2,map.config.tileSize*2);
  for(const sector of field.userData.walkable){
    const size=map.config.sectorSize;
    for(let dz=step/2;dz<size;dz+=step)for(let dx=step/2;dx<size;dx+=step)consider(sector.x-dx,sector.z+dz);
  }
  return spawn;
}
function startWalking(point,ground,yaw,trace){
  state.walking=true;
  state.fly=false;
  view.beginWalk(createWalker(point,ground,yaw,trace));
  updateNavigation();
  void loadWalkerModel();
}

async function toggleWalk(){
  const map=state.map;
  if(state.walkRequest||!(map?.bsp||map?.overview))return;
  if(state.walking){
    resetWalk();
    updateNavigation();
    return;
  }
  if(map.bsp||map.overview.objectsOnly){
    const navigation=map.bsp?(map.navigation??=makeMeshNavigation([map.bsp])):
      makeMeshNavigation([...map.ready.values()].map(field=>field.userData.objects),
        map.overview.centers.get(map.center)?.point.y??0);
    const point=navigation.spawn(map.spawnPoint??(state.fly?view.navigationPoint():null));
    if(!point){status('Nie znaleziono podłogi dostępnej do spaceru.');return;}
    startWalking(point,navigation.ground,view.heading(),navigation.trace);
    return;
  }
  const startingPoint=view.navigationPoint();
  const heading=view.heading();
  const current=fieldAt(map.config,startingPoint);
  const first=map.center>=0&&map.overview.centers.has(current)?current:map.overview.startingField;
  const position=first===current?startingPoint:map.overview.centers.get(first).point;
  const request={};
  state.walkRequest=request;
  state.fly=false;
  updateNavigation();
  status('Szukam miejsca startu spaceru…');
  stream(map,first);
  let start=null;
  for(const id of [first,...[...map.targets].filter(id=>id!==first)]){
    await addField(map,id);
    if(state.map!==map||state.walkRequest!==request)return;
    start=walkSpawn(map,id,position,heading);
    if(start)break;
  }
  if(state.map!==map||state.walkRequest!==request)return;
  state.walkRequest=null;
  if(!start){
    updateNavigation();
    status('Tu nie ma suchego i dostępnego terenu. Wybierz inne miejsce na mapie.');
    return;
  }
  const navigation=makeTerrainNavigation(map.config,
    id=>map.ready.get(id)?.userData.objects,(x,z)=>walkGround(map,x,z));
  const surface=navigation.ground(start.point.x,start.point.z,start.point.y,.3);
  if(surface&&surface.waterDepth<=.2)start.point.y=surface.height;
  startWalking(start.point,navigation.ground,start.yaw,navigation.trace);
  stream(map,fieldAt(map.config,start.point));
}

const walkerDialog=$('walker-dialog');
const walkerFilters=$('walker-filters');
const walkerGroupSelect=$('walker-group');
const randomButton=$('walker-random');
const walkerCategories=new Map();
for(const [group,label] of walkerGroups){
  const option=new Option('',group);
  bindText(option,label);
  walkerGroupSelect.add(option);
  const checkbox=document.createElement('input');
  checkbox.type='checkbox';
  checkbox.value=group;
  checkbox.checked=true;
  const row=document.createElement('label'),caption=document.createElement('span');
  bindText(caption,label);
  row.append(checkbox,caption);
  $('walker-filter-options').append(row);
  walkerCategories.set(group,{checkbox,option});
}
let walkerPage=0;
const walkerPageSize=36;

function defaultWalker(){
  const players=state.walkerModels.filter(item=>item.group==='players');
  for(const name of ['a_hch_h_m','a_hum_m_ad']){
    const model=players.find(item=>stem(item.path.split('/').at(-1))===name);
    if(model)return model;
  }
  return null;
}

function updateWalkerCategories(){
  const available=new Set(state.walkerModels.map(item=>item.group));
  for(const [group,{checkbox,option}] of walkerCategories){
    checkbox.disabled=option.disabled=!available.has(group);
  }
  updateWalkerRandom();
}

function updateWalkerRandom(){
  const available=[...walkerCategories.values()].some(({checkbox})=>checkbox.checked&&!checkbox.disabled);
  randomButton.disabled=!available||Boolean(state.randomRequest);
  bindLabel(randomButton,'title',available?'Wylosuj model spaceru':'Zaznacz kategorię, która zawiera modele.');
}

function renderWalkerChoices(){
  const query=$('walker-search').value.trim().toLowerCase();
  const category=walkerGroupSelect.value;
  const matches=state.walkerModels.filter(entry=>(category==='all'||entry.group===category)&&
    matchesSearch(entry,query));
  const pages=Math.max(1,Math.ceil(matches.length/walkerPageSize));
  walkerPage=Math.min(walkerPage,pages-1);
  const page=walkerPage+1;
  bindText($('walker-page'),()=>page+' / '+pages+' · '+t('{0} modeli',number(matches.length)));
  $('walker-prev').disabled=walkerPage===0;
  $('walker-next').disabled=walkerPage+1>=pages;
  const list=$('walker-results');
  list.replaceChildren();
  for(const entry of matches.slice(walkerPage*walkerPageSize,(walkerPage+1)*walkerPageSize)){
    const row=document.createElement('button');
    row.className='item';
    row.type='button';
    row.setAttribute('aria-pressed',String(entry===state.avatar));
    const name=document.createElement('span'),path=document.createElement('small');
    bindText(name,()=>assetCaption(entry));
    path.textContent=entry.originalPath??entry.path;
    row.append(name,path);
    row.addEventListener('click',()=>chooseWalker(entry));
    list.append(row);
  }
  if(!matches.length){
    const empty=document.createElement('p');
    bindText(empty,'Brak modeli pasujących do wyszukiwania.');
    list.append(empty);
  }
  list.scrollTop=0;
}
function discardPreparedWalker(){
  if(state.preparedWalker)release(state.preparedWalker);
  state.preparedWalker=null;
}
function cancelWalkerRandom(){
  if(!state.randomRequest)return;
  state.randomRequest.abort();
  state.randomRequest=null;
  updateWalkerRandom();
}
function chooseWalker(item,prepared=null){
  cancelWalkerRandom();
  discardPreparedWalker();
  state.preparedWalker=prepared;
  state.avatar=item;
  bindText($('walker'),()=>item?t('Model: {0}',assetCaption(item)):t('Model spaceru'));
  bindLabel($('walker'),'title',()=>item?.originalPath??item?.path??t('Wybierz model spaceru'));
  if(walkerDialog.open)walkerDialog.close();
  if(state.walking)void loadWalkerModel();
}

async function readWalkerModel(item,signal){
  const buffer=await get(assetURL(item.id),{signal}).then(r=>r.arrayBuffer());
  signal.throwIfAborted();
  return parseActorModel(buffer,item,{animation:true});
}

async function randomizeWalker(){
  if(state.randomRequest||randomButton.disabled)return;
  const selected=new Set([...walkerCategories].filter(([,category])=>category.checkbox.checked&&!category.checkbox.disabled)
    .map(([group])=>group));
  const candidates=state.walkerModels.filter(item=>selected.has(item.group));
  const previous=candidates.indexOf(state.avatar);
  if(candidates.length>1&&previous>=0)candidates.splice(previous,1);
  const controller=new AbortController(),signal=controller.signal;
  state.randomRequest=controller;
  walkerFilters.open=false;
  updateWalkerRandom();
  status('Losowanie modelu…');
  try{
    for(let attempts=0;candidates.length&&attempts<8;attempts++){
      const index=Math.floor(Math.random()*candidates.length);
      const item=candidates[index];
      candidates[index]=candidates.at(-1);
      candidates.pop();
      let model;
      try{
        model=await readWalkerModel(item,signal);
        measureWalkerModel(model);
      }catch(error){
        if(model)release(model);
        if(signal.aborted)return;
        diagnose('błąd podglądu',item.path+' · '+error.message);
        continue;
      }
      chooseWalker(item,model);
      status('Wylosowany model: {0}',item.name);
      if(state.walking)view.focusCanvas();
      return;
    }
    status('Nie udało się wylosować modelu do podglądu.');
  }finally{
    if(state.randomRequest===controller){
      state.randomRequest=null;
      updateWalkerRandom();
    }
  }
}

async function loadWalkerModel(){
  state.avatarRequest?.abort();
  const item=state.avatar;
  if(!item){view.setWalkerModel(null);return;}
  const controller=new AbortController();
  const signal=controller.signal;
  state.avatarRequest=controller;
  let model=state.preparedWalker;
  state.preparedWalker=null;
  try{
    model??=await readWalkerModel(item,signal);
    await attachTextures(model,item,signal);
    if(!signal.aborted&&state.dressedWalker===item.path)await studio.apply(model,signal);
    if(signal.aborted||!state.walking)return;
    const selectedModel=model;
    view.setWalkerModel(selectedModel,!actorGroups.has(item.group));
    model=null;
    status('Model spaceru: {0}',item.name);
    const clips=selectedModel.animationRig?await loadLocomotion(item,selectedModel.animationRig.bones,signal):{};
    if(signal.aborted||!state.walking)return;
    view.setWalkerAnimations(clips);
    diagnose('animacje spaceru',item.path+' · '+Object.entries(clips).map(([role,clip])=>role+'='+clip.name).join(' · '));
    bindLabel($('walker'),'title',()=>item.path+'\n'+(clips.walk?t('Animacja chodu: {0}',clips.walk.name):
      clips.run?t('Ruch korzysta z klipu biegu: {0}',clips.run.name):t('Brak zgodnej animacji ruchu')));
  }catch(error){
    if(!signal.aborted)status(()=>t('Nie udało się użyć modelu {0} · {1}',item.name,t(error.message)));
  }finally{
    if(model)release(model);
    if(state.avatarRequest===controller)state.avatarRequest=null;
  }
}
async function loadLocomotion(item,bones,signal){
  const files=matchingAnimations(item,state.data);
  const clips={};
  await Promise.all(['idle','walk','run','fly','hover'].map(async role=>{
    const candidates=animationCandidates(files,role);
    for(const file of role==='hover'?candidates:candidates.slice(0,5)){
      if(signal.aborted)return;
      try{
        const data=await get(assetURL(file.id),{signal}).then(response=>response.arrayBuffer());
        clips[role]=readHAnim(data,bones,file.name,{stationary:true});
        return;
      }catch(error){if(!signal.aborted)console.info(file.name,error.message);}
    }
  }));
  return clips;
}
$('walker').addEventListener('click',()=>{
  walkerPage=0;
  walkerGroupSelect.value=state.avatar?.group??'all';
  $('walker-search').value='';
  renderWalkerChoices();
  walkerDialog.showModal();
  $('walker-search').focus();
});
$('walker-search').addEventListener('input',()=>{walkerPage=0;renderWalkerChoices();});
$('walker-group').addEventListener('change',()=>{walkerPage=0;renderWalkerChoices();});
$('walker-prev').addEventListener('click',()=>{walkerPage--;renderWalkerChoices();});
$('walker-next').addEventListener('click',()=>{walkerPage++;renderWalkerChoices();});
$('close-walker').addEventListener('click',()=>walkerDialog.close());
$('default-walker').addEventListener('click',()=>chooseWalker(defaultWalker()));
walkerDialog.addEventListener('close',()=>{if(state.walking)view.focusCanvas();});
randomButton.addEventListener('click',()=>void randomizeWalker());
walkerFilters.addEventListener('change',updateWalkerRandom);
document.addEventListener('pointerdown',event=>{
  if(walkerFilters.open&&!walkerFilters.contains(event.target))walkerFilters.open=false;
});

function fieldAt(config,position){
  const col=Math.floor((position.x+config.halfSize)/config.fieldSize);
  const row=Math.floor((position.z+config.halfSize)/config.fieldSize);
  return col<0||row<0||col>=config.fieldsAcross||row>=config.fieldsAcross?-1:row*config.fieldsAcross+col;
}
function fieldAtmosphere(map,number){
  if(map.fieldProperties.has(number))return map.fieldProperties.get(number);
  const grid=map.config.fieldsAcross,col=number%grid,row=Math.floor(number/grid);
  for(const [x,z] of [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,-1],[-1,1],[1,1]]){
    const c=col+x,r=row+z;
    if(c<0||c>=grid||r<0||r>=grid)continue;
    const asset=map.fieldProperties.get(r*grid+c);
    if(asset!==undefined)return asset;
  }
}

async function updateAtmosphere(map,field){
  if(!map.fieldProperties.size)return;
  const id=field<0?undefined:fieldAtmosphere(map,field);
  if(map.atmosphereAsset===id)return;
  map.atmosphereAsset=id;
  const revision=++map.atmosphereRevision;
  if(id===undefined){
    map.atmosphereKey=null;
    view.setAtmosphere(null);
    return;
  }
  const signal=map.controller.signal;
  if(!map.atmosphereData.has(id)){
    const load=get(assetURL(id),{signal}).then(response=>response.arrayBuffer())
      .then(data=>readFieldAtmosphere(data,map.config)).catch(()=>null);
    map.atmosphereData.set(id,load);
  }
  const raw=await map.atmosphereData.get(id);
  if(map!==state.map||map.atmosphereRevision!==revision)return;
  if(!raw){
    map.atmosphereKey=null;
    view.setAtmosphere(null);
    return;
  }
  const key=JSON.stringify(raw);
  if(key===map.atmosphereKey)return;
  const layers=await Promise.all(raw.layers.map(async layer=>{
    if(!layer.name)return layer;
    if(!map.skyTextures.has(layer.name)){
      const load=get(assetURL(map.item.id,'sky/'+layer.name),{signal})
        .then(response=>makeTexture(response)).then(texture=>{
          texture.wrapT=THREE.ClampToEdgeWrapping;
          return texture;
        }).catch(()=>null);
      map.skyTextures.set(layer.name,load);
    }
    return {...layer,texture:await map.skyTextures.get(layer.name)};
  }));
  if(map!==state.map||map.atmosphereRevision!==revision)return;
  map.atmosphereKey=key;
  view.setAtmosphere({...raw,layers});
  diagnose('mapa GWP',map.item.path+' · atmosfera pola '+field+' · niebo '+(layers[0].name||'kolory')+
    ' · mgła '+raw.fog.near+'–'+raw.fog.far);
}

async function openMap(item,request){
  const controller=new AbortController();
  const textures=resourceCache({limit:128,bytes:64<<20,dispose:disposeTexture,measure:textureBytes});
  const models=resourceCache({limit:80,bytes:96<<20,dispose:model=>{
    if(model.mapAnimation)release(model.mapAnimation.model);
    release(model);
  },measure:model=>model.userData.cacheBytes});
  const world=item.path.toLowerCase().split('/')[1];
  const map={controller,item,world,textureCache:textures,modelCache:models,config:null,overview:null,fields:new Map(),models:new Map(),subject:new THREE.Group(),
    project:createMapProject(),layers:readLayerVisibility(),spawns:new Map(),spawnRevision:0,animated:new Map(),
    uvAnimated:new Map(),motionTime:0,waterEffects:new Map(),effectCount:0,effectLoading:0,
    atmosphereData:new Map(),skyTextures:new Map(),atmosphereRevision:0,
    ready:new Map(),pending:new Map(),targets:new Set(),placements:0,detected:0,errors:0,center:-1};
  state.map=map;
  map.motion=map.layers.motion;
  const options={signal:controller.signal};
  const [config,list,properties]=await Promise.all([
    get(assetURL(item.id),options).then(r=>r.arrayBuffer()).then(readWorldConfig),
    get('api/fields/'+encodeURIComponent(world),options).then(r=>r.json()),
    get('api/field-properties/'+encodeURIComponent(world),options).then(r=>r.json()).catch(()=>null)
  ]);
  if(request!==state.request)return;
  if(!list.length)throw new Error('Brak sektorów wfif dla tego świata.');
  map.config=config;
  map.fieldProperties=new Map(Object.entries(properties??{}).map(([field,id])=>[Number(field),id]));
  map.fields=new Map(list.map(field=>[Number(field.name.match(/\d+/)?.[0]),field]));
  for(const entry of state.entries)if(entry.group==='objects')map.models.set(stem(entry.name),entry);
  for(const entry of state.entries)if(entry.group==='effects'&&/\.eff#/i.test(entry.path)&&/water[_-]?fall/i.test(entry.name)){
    map.waterEffects.set(entry.name.toLowerCase(),entry);
  }
  showMessage('Wczytywanie całej mapy…',()=>item.name);
  const response=await get('api/overview/'+item.id+'?maxAtlas='+view.maxTextureSize,options);
  const assets=await makeOverview(config,response,(done,total)=>{
    if(map===state.map)status(()=>t('Odczyt terenu: {0} / {1}',number(done),number(total)));
  },preview=>{
    if(map!==state.map){release(preview.mesh);return;}
    view.setSubject(preview.mesh,true);
    view.setGrid(false);
    $('message').hidden=true;
  });
  if(request!==state.request){release(assets.mesh);return;}
  map.overview=assets;
  const expectedObjects=[...assets.centers.values()].reduce((sum,field)=>sum+field.objects,0);
  const fieldBytes=[...assets.centers.keys()].reduce((sum,id)=>sum+(map.fields.get(id)?.size??0),0);
  map.fullDetail=assets.centers.size<=25&&
    (assets.objectsOnly||(expectedObjects>0&&expectedObjects<=1500&&fieldBytes<=(64<<20)));
  diagnose('mapa GWP',item.path+' · pola z zawartością '+assets.centers.size+'/'+map.fields.size+
    ' · sektory '+assets.sectorCount+' · obiekty statyczne w polach '+expectedObjects);
  assets.mesh.visible=!assets.objectsOnly;
  map.subject.add(assets.mesh);
  view.setSubject(map.subject,false);
  view.fit(assets.mesh,true);
  if(assets.objectsOnly||map.fullDetail){
    stream(map,assets.startingField);
    await Promise.all([...map.targets].map(id=>addField(map,id)));
    if(request!==state.request)return;
    fitMap(map);
    if(map.fullDetail)diagnose('szczegóły mapy',item.path+' · pola '+map.ready.size+'/'+map.targets.size+
      ' · obiekty '+map.placements+'/'+map.detected+' · błędy odczytu '+map.errors);
  }
  const missingObjects=assets.objectsOnly&&!map.placements;
  const missingModelsMessage='W polach mapy są pozycje obiektów, ale nie udało się wczytać ich modeli DFF.';
  if(missingObjects&&matchingBsp(item,state.entries))throw new Error(missingModelsMessage);
  view.setGrid(false);
  $('camera').hidden=false;
  $('walk').hidden=false;
  $('walker-controls').hidden=false;
  toolsPanel.show(true);
  $('field-jump').hidden=false;
  $('field-number').value='';
  $('field-number').max=String(config.fieldsAcross**2-1);
  bindText($('fit'),'Cała mapa');
  $('fit').disabled=false;
  if(missingObjects){
    diagnose('błąd podglądu',item.path+' · '+missingModelsMessage);
    showMessage('Brak podglądu obiektów',missingModelsMessage);
  }else $('message').hidden=true;
  updateNavigation();
  view.setAtmosphereMotion(map.layers.motion);
  view.onCamera(({focus,position,radius,mode})=>{
    if(map!==state.map||state.walkRequest)return;
    void updateAtmosphere(map,mode==='orbit'?-1:fieldAt(config,position));
    if(map.fullDetail)return;
    const next=mode!=='orbit'?fieldAt(config,position):
      radius<config.fieldSize*4?fieldAt(config,focus):-1;
    if(assets.objectsOnly&&(state.walking||!assets.centers.has(next)))return;
    if(map.center!==next)stream(map,next);
  });
  view.onAnimation(delta=>stepMapAnimations(map,delta));
  mapStatus(map);
  void autoSpawns(map);
}

function stepMapAnimations(map,delta){
  const animateEffects=map.layers.water&&map.effectCount>0;
  if(!map.layers.motion||(!map.uvAnimated.size&&!map.animated.size&&!animateEffects))return false;
  map.motionTime+=delta;
  const updated=new Set();
  for(const [group,textures] of map.uvAnimated){
    if(!group.parent?.visible||!group.parent.parent?.visible||updated.has(textures))continue;
    updated.add(textures);
    for(const animation of textures)animation.update(map.motionTime,true);
  }
  let count=0;
  for(const [object,animation] of map.animated){
    if(!object.visible||!object.parent?.parent?.visible)continue;
    animation.mixer.update(delta);
    if(++count>=40)break;
  }
  if(animateEffects)for(const draw of map.ready.values())for(const object of draw.userData.effects.children){
    const {update,duration,warmup}=object.userData.effectMotion;
    update(warmup+map.motionTime%(duration-warmup));
  }
  return count>0||updated.size>0||animateEffects;
}

function replaceSpawns(map,rows){
  if(rows.length>150000)throw new Error('Zbyt wiele rozmieszczeń NPC i mobów.');
  const byModel=new Map(),byActorName=new Map(),placed=new Map(),records=[];
  for(const entry of state.entries){
    if(!['npcs','mobs','players','characters'].includes(entry.group))continue;
    byModel.set(entry.group+'|'+entry.path.toLowerCase(),entry);
    const modelName=stem(entry.path.split('/').at(-1));
    const key=entry.group+'|'+modelName;
    if(!byModel.has(key))byModel.set(key,entry);
    if(!byActorName.has(modelName))byActorName.set(modelName,entry);
  }
  for(const entry of rows){
    if(!entry||!['npcs','mobs'].includes(entry.group)||typeof entry.model!=='string'||
      !Array.isArray(entry.position)||entry.position.length!==3||!entry.position.every(Number.isFinite)||
      (entry.yaw!=null&&!Number.isFinite(entry.yaw)))throw new Error('Plik zawiera nieprawidłowe rozmieszczenie NPC lub moba.');
    const field=fieldAt(map.config,{x:entry.position[0],z:entry.position[2]});
    if(!map.overview.centers.has(field))continue;
    const name=entry.model.toLowerCase().replaceAll('\\','/');
    const modelName=stem(name.split('/').at(-1));
    const model=byModel.get(entry.group+'|'+name)??byModel.get(entry.group+'|'+modelName)??byActorName.get(modelName);
    if(!model)continue;
    const yaw=entry.yaw??0;
    const record={group:entry.group,model:model.path,position:entry.position,yaw};
    for(const key of ['id','actor'])if(Number.isSafeInteger(entry[key]))record[key]=entry[key];
    records.push(record);
    if(!placed.has(field))placed.set(field,[]);
    placed.get(field).push({model,actorGroup:entry.group,position:record.position,scale:[1,1,1],rotation:[0,yaw,0],id:record.id,actor:record.actor});
  }
  map.project.spawns=records;
  map.spawns=placed;
  for(const [field,draw] of map.ready){
    const old=draw.userData.entities,root=new THREE.Group();
    draw.remove(old);
    release(old);
    draw.userData.entities=root;
    draw.add(root);
    void addPlacedModels(map,draw,root,map.spawns.get(field)??[],false);
  }
  mapStatus(map);
  return records.length;
}

async function autoSpawns(map){
  const available=new Map(state.data.map(item=>[item.name.toLowerCase(),item]));
  if(!available.size)return;
  const revision=map.spawnRevision;
  try{
    const results=await collectRdfSpawns(map.world,available,item=>get(assetURL(item.id),{signal:map.controller.signal}).then(r=>r.arrayBuffer()));
    if(state.map===map&&revision===map.spawnRevision&&results.length)replaceSpawns(map,results.flatMap(result=>result.rows));
  }catch(error){if(!map.controller.signal.aborted)console.info('Rozmieszczenia:',error.message);}
}

async function importSpawns(map,filesOrRows,project=false){
  const revision=++map.spawnRevision;
  let rows=filesOrRows;
  if(!project){
    const files=filesOrRows;
    if(files.some(file=>file.size>40<<20))throw new Error('Jeden z plików rozmieszczenia jest zbyt duży.');
    if(files.some(file=>file.name.toLowerCase().endsWith('.rdf'))){
      const available=new Map(state.data.map(item=>[item.name.toLowerCase(),item]));
      for(const file of files)available.set(file.name.toLowerCase(),file);
      const results=await collectRdfSpawns(map.world,available,item=>item instanceof File?item.arrayBuffer():
        get(assetURL(item.id),{signal:map.controller.signal}).then(r=>r.arrayBuffer()));
      if(!results.length)throw new Error('Wybierz pasujące tabele Spawn_NPC lub Spawn_MOB i Table_NPC_Data lub Table_MOB_Data.');
      rows=results.flatMap(result=>result.rows);
    }else{
      rows=[];
      for(const file of files){
        const data=JSON.parse(await file.text());
        if(data.world!==map.world||!Array.isArray(data.spawns))throw new Error('Plik rozmieszczenia musi podawać nazwę tej mapy i listę spawns.');
        rows.push(...data.spawns);
      }
    }
  }
  if(state.map!==map||revision!==map.spawnRevision)return 0;
  return replaceSpawns(map,rows);
}

function refreshMapLayers(map){
  map.overview.mesh.visible=map.layers.terrain&&!map.overview.objectsOnly;
  view.setAtmosphereMotion(map.layers.motion);
  const rebuild=map.motion!==map.layers.motion;
  map.motion=map.layers.motion;
  for(const [id,field] of map.ready){
    if(rebuild){
      replacePlacementRoot(field,'objects');
      replacePlacementRoot(field,'entities');
      map.placements-=field.userData.placed??0;
      field.userData.placed=0;
      void addPlacedModels(map,field,field.userData.objects,field.userData.placementList,true);
      void addPlacedModels(map,field,field.userData.entities,map.spawns.get(id)??[],false);
    }
    applyFieldLayers(map,field);
  }
  mapStatus(map);
  view.invalidate();
}
function replacePlacementRoot(draw,kind){
  const old=draw.userData[kind],root=new THREE.Group();
  draw.remove(old);
  release(old);
  draw.userData[kind]=root;
  draw.add(root);
  return root;
}
function applyFieldLayers(map,draw){
  const {terrain,water,objects,entities,effects}=draw.userData;
  terrain.visible=map.layers.terrain&&draw.userData.terrainReady;
  water.visible=map.layers.water;
  effects.visible=map.layers.water;
  objects.visible=map.layers.objects;
  objects.walkNavigation=null;
  for(const root of [objects,entities])for(const batch of root.children)batch.userData.refresh?.();
}

function goToPoint(point){
  const map=state.map;
  if(!map?.overview)return;
  resetWalk();
  state.fly=false;
  updateNavigation();
  view.lookAtPoint(point,map.config.fieldSize*1.65);
  stream(map,fieldAt(map.config,point));
}

function nearby(map,id){
  const grid=map.config.fieldsAcross,col=id%grid,row=Math.floor(id/grid),targets=new Set();
  if(map.fullDetail)return new Set(map.overview.centers.keys());
  if(id<0)return targets;
  for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
    const x=col+dx,y=row+dy;
    if(x>=0&&y>=0&&x<grid&&y<grid&&map.overview.centers.has(y*grid+x))targets.add(y*grid+x);
  }
  return targets;
}
function stream(map,id){
  map.center=id;
  if(document.activeElement!==$('field-number'))$('field-number').value=id<0?'':String(id);
  map.targets=nearby(map,id);
  for(const [number,field] of map.ready)if(!map.targets.has(number)){
    map.ready.delete(number);
    map.overview.hideField(number,false);
    map.placements-=field.userData.placed??0;
    map.detected-=field.userData.detected??0;
    map.effectCount-=field.userData.effects.children.length;
    map.subject.remove(field);
    release(field);
  }
  if(map.targets.has(id))void addField(map,id);
  for(const target of map.targets)if(target!==id)void addField(map,target);
  mapStatus(map);
}
async function addField(map,id){
  const existing=map.pending.get(id);
  if(existing)return existing;
  if(map.ready.has(id))return;
  const field=map.fields.get(id);
  if(!field)return;
  const signal=map.controller.signal;
  const task=loadField(map,id,field,signal);
  map.pending.set(id,task);
  return task;
}
async function loadField(map,id,field,signal){
  let draw;
  try{
    const data=await get(assetURL(field.id),{signal}).then(r=>r.arrayBuffer());
    if(map!==state.map||!map.targets.has(id))return;
    const sectors=readField(data,id,map.config,map.models,map.waterEffects);
    if(!sectors.length)return;
    draw=new THREE.Group();
    const placementList=[];
    const colored=sectors.filter(sector=>sector.texture.toLowerCase()!=='ntl'||sector.layers.length);
    draw.userData.walkable=colored;
    const terrain=new THREE.Group(),water=new THREE.Group(),objects=new THREE.Group(),entities=new THREE.Group(),effects=new THREE.Group();
    Object.assign(draw.userData,{terrain,water,objects,entities,effects,terrainReady:false});
    draw.add(terrain,water,objects,entities,effects);
    for(const sector of colored){
      terrain.add(terrainMesh(sector,map.config));
    }
    for(const sector of sectors)for(const placement of sector.placements){
      placement.key=placementId(id,placement);
      placement.technical=/(^|[\/_.-])(block(?:er)?|collision|col|occluder|invisible|navi|navmesh|dummy)\d*(?=[\/_.-]|$)/i.test(placement.model.path);
      placementList.push(placement);
    }
    for(const sector of sectors)if(sector.water)water.add(waterMesh(sector,map.config));
    draw.userData.placementList=placementList;
    draw.userData.detected=sectors.reduce((sum,sector)=>sum+sector.objects+sector.dojoCount,0);
    map.detected+=draw.userData.detected;
    map.ready.set(id,draw);
    map.subject.add(draw);
    applyFieldLayers(map,draw);
    view.applyWire(draw);
    mapStatus(map);
    const placed=addPlacedModels(map,draw,objects,placementList,true);
    const waterEffects=addMapWaterEffects(map,draw,sectors.flatMap(sector=>sector.effects));
    void addPlacedModels(map,draw,entities,map.spawns.get(id)??[],false);
    await attachTerrain(map,draw,colored);
    if(draw.parent&&map===state.map){
      draw.userData.terrainReady=true;
      let rendered=0;
      for(const [index,sector] of sectors.entries()){
        if(sector.texture.toLowerCase()!=='ntl'||sector.layers.length)rendered|=1<<index;
      }
      map.overview.hideField(id,true,rendered);
      applyFieldLayers(map,draw);
      view.invalidate();
    }
    if(map.overview.objectsOnly||map.fullDetail)await Promise.all([placed,waterEffects]);
  }catch(error){
    if(map!==state.map||error.name==='AbortError')return;
    map.errors++;
    diagnose('błąd pola',map.item.path+' · '+id+' · '+error.message);
    mapStatus(map);
  }finally{map.pending.delete(id);}
}

async function addMapWaterEffects(map,draw,placements){
  const signal=map.controller.signal;
  const visible=placements.slice(0,Math.max(0,20-map.effectCount-map.effectLoading));
  map.effectLoading+=visible.length;
  await Promise.all(visible.map(async placement=>{
    try{
      const effect=await loadEffectScene(placement.effect,signal);
      if(map!==state.map||!draw.parent||!effect.rendered){
        release(effect.scene);
        return;
      }
      const warmup=Math.min(2,effect.duration*.25);
      effect.scene.userData.effectMotion={update:effect.update,duration:effect.duration,warmup};
      effect.scene.userData.effectName=placement.effect.name;
      applyPlacement(effect.scene,placement);
      effect.update(warmup);
      draw.userData.effects.add(effect.scene);
      map.effectCount++;
      view.invalidate();
    }catch(error){
      if(!signal.aborted)diagnose('błąd podglądu',placement.effect.path+' · '+error.message);
    }finally{map.effectLoading--;}
  }));
}

function terrainFallbackColor(name){
  const rgb=/grass/i.test(name)?[132,151,79]:
    /sand|beach/i.test(name)?[194,170,123]:
    /snow|ice/i.test(name)?[207,220,227]:
    /rock|stone/i.test(name)?[131,126,117]:
    /coral/i.test(name)?[133,129,111]:[150,128,99];
  return new THREE.Color().setRGB(...rgb.map(channel=>channel/255),THREE.SRGBColorSpace);
}

function applyTerrainLayers(material,sector,base,layers,config){
  const masks=[],leases=[],uniforms={},declarations=[],blends=[];
  function registerTexture(key,lease,transform){
    const [xx,xz,zx,zz,tx,tz]=transform;
    uniforms[key]={value:lease.value};
    uniforms[key+'Transform']={value:new THREE.Matrix3().set(xx,zx,tx,xz,zz,tz,0,0,1)};
    uniforms[key+'Flip']={value:lease.value.userData.compressedDDS?0:1};
    declarations.push('uniform sampler2D '+key+'; uniform mat3 '+key+'Transform; uniform float '+key+'Flip;');
    leases.push(lease.drop);
    return 'dboReadTexture('+key+','+key+'Transform,'+key+'Flip)';
  }
  let surface;
  if(base)surface=registerTexture('dboBase',base,sector.transform);
  else {
    uniforms.dboFallback={value:terrainFallbackColor(sector.texture)};
    declarations.push('uniform vec3 dboFallback;');
    surface='dboFallback';
  }
  for(const [i,{lease,layer}] of layers.entries()){
    const mask=new THREE.DataTexture(layer.mask,config.tiles,config.tiles,THREE.RedFormat);
    mask.minFilter=mask.magFilter=THREE.LinearFilter;
    mask.needsUpdate=true;
    masks.push(mask);
    const name='dboMask'+i;
    const source=registerTexture('dboLayer'+i,lease,layer.transform);
    uniforms[name]={value:mask};
    declarations.push('uniform sampler2D '+name+';');
    blends.push('dboColor=mix(dboColor,'+source+',texture2D('+name+',vDboUV).r);');
  }
  const shadow=sector.shadow;
  const shadowVertex=shadow?`
    varying vec2 vDboShadowUV;
    uniform vec4 dboShadowX,dboShadowY;
  `:'';
  if(shadow){
    const data=new Uint8Array(shadow.size**2*4);
    for(let i=0,source=0;i<data.length;i+=4,source+=shadow.channels){
      data[i]=shadow.pixels[source];
      data[i+1]=shadow.pixels[source+1];
      data[i+2]=shadow.pixels[source+2];
      data[i+3]=255;
    }
    const texture=new THREE.DataTexture(data,shadow.size,shadow.size);
    texture.name='Cień terenu';
    texture.colorSpace=THREE.SRGBColorSpace;
    texture.minFilter=texture.magFilter=THREE.LinearFilter;
    texture.needsUpdate=true;
    masks.push(texture);
    uniforms.dboShadow={value:texture};
    for(const [key,direction] of [['dboShadowX',shadow.right],['dboShadowY',shadow.up]]){
      const axis=new THREE.Vector3().fromArray(direction).multiplyScalar(-.5/shadow.window);
      uniforms[key]={value:new THREE.Vector4(axis.x,axis.y,axis.z,.5-axis.dot(new THREE.Vector3().fromArray(shadow.origin)))};
    }
    declarations.push('varying vec2 vDboShadowUV; uniform sampler2D dboShadow;');
    blends.push(`if(all(greaterThanEqual(vDboShadowUV,vec2(0.0)))&&all(lessThanEqual(vDboShadowUV,vec2(1.0))))
      dboColor*=texture2D(dboShadow,vDboShadowUV).rgb;`);
  }
  material[resourceLeases]=leases;
  material.userData.layerTextures=masks;
  material.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,uniforms);
    shader.vertexShader='varying vec2 vDboUV;\n'+shadowVertex+shader.vertexShader.replace(
      '#include <uv_vertex>','#include <uv_vertex>\nvDboUV=uv;'+
      (shadow?'\nvDboShadowUV=vec2(dot(dboShadowX,vec4(position,1.0)),dot(dboShadowY,vec4(position,1.0)));':''));
    const functions=`
      varying vec2 vDboUV;
      vec3 dboReadTexture(sampler2D image, mat3 transform, float flip){
        vec2 coordinate=(transform*vec3(vDboUV,1.0)).xy;
        coordinate.y=mix(coordinate.y,1.0-coordinate.y,flip);
        return texture2D(image,coordinate).rgb;
      }
    `;
    shader.fragmentShader=functions+declarations.join('\n')+'\n'+shader.fragmentShader.replace(
      '#include <map_fragment>',[
        'vec3 dboColor='+surface+';',
        ...blends,
        'diffuseColor.rgb*=dboColor;'
      ].join('\n'));
  };
  material.customProgramCacheKey=()=> 'dbo-terrain-'+Boolean(base)+'-'+layers.length+'-'+Boolean(shadow);
  material.color.set(0xffffff);
  material.needsUpdate=true;
}

async function attachTerrain(map,draw,sectors){
  const signal=map.controller.signal;
  const load=name=>name.toLowerCase()==='ntl'?null:map.textureCache.acquire(stem(name),async ()=>{
    try{return await makeTexture(await get(assetURL(map.item.id,name),{signal}),view.compressedDDS);}
    catch{return null;}
  });
  await Promise.all(sectors.map(async (sector,i)=>{
    const [base,layers]=await Promise.all([
      load(sector.texture),
      Promise.all(sector.layers.map(async layer=>({layer,lease:await load(layer.name)})))
        .then(entries=>entries.filter(entry=>entry.lease))
    ]);
    if(!draw.parent||signal.aborted){
      base?.drop();
      for(const item of layers)item.lease.drop();
      return;
    }
    applyTerrainLayers(draw.userData.terrain.children[i].material,sector,base,layers,map.config);
  }));
}

async function loadMapModel(item,signal,animate){
  const buffer=await get(assetURL(item.id),{signal}).then(r=>r.arrayBuffer());
  const files=animate?matchingAnimations(item,state.data):[];
  const candidates=[...new Set([...animationCandidates(files,'idle'),...files])];
  const model=parseDff(buffer);
  await attachTextures(model,item,signal);
  if(candidates.length&&!signal.aborted){
    let animated;
    try {
      animated=parseDff(buffer,{animation:true});
      if(animated.animationRig){
        for(const candidate of candidates){
          if(signal.aborted)break;
          let data,clip;
          try{
            data=await readAsset(candidate,signal);
            clip=readHAnim(data,animated.animationRig.bones,candidate.name,{stationary:true});
          }catch(error){
            if(!signal.aborted)console.info(candidate.name,error.message);
            continue;
          }
          await attachTextures(animated,item,signal);
          model.mapAnimation={model:animated,clip,bytes:data.byteLength};
          animated=null;
          break;
        }
      }
    }catch(error){if(!signal.aborted)console.info(item.name,error.message);}
    finally{if(animated)release(animated);}
  }
  if(animate&&item.group==='objects'&&!signal.aborted){
    const file=findObjectUvFile(item.path,state.uvFiles);
    let dictionary=new Map();
    if(file)try{
      dictionary=readUvDictionary(await get(assetURL(file.id),{signal}).then(response=>response.arrayBuffer()));
    }catch(error){if(!signal.aborted)diagnose('błąd podglądu',file.path+' · '+error.message);}
    model.mapUvMotion=[model,model.mapAnimation?.model].filter(Boolean)
      .map(object=>bindUvAnimations(object,dictionary,item.name,{map:true})).filter(Boolean);
  }
  const maps=new Set();
  model.traverse(object=>{
    for(const material of [object.material].flat())if(material?.map)maps.add(material.map);
  });
  const bytes=buffer.byteLength+[...maps].reduce((total,texture)=>total+textureBytes(texture),0);
  model.userData.cacheBytes=model.mapAnimation?bytes*2+model.mapAnimation.bytes:bytes;
  return model;
}
function applyPlacement(object,placement){
  object.scale.fromArray(placement.scale);
  object.position.fromArray(placement.position);
  object.rotation.set(...placement.rotation.map(THREE.MathUtils.degToRad));
}

function placeModelBatch(lease,placements,map){
  const group=new THREE.Group(),model=lease.value,meshes=[];
  if(model.mapUvMotion?.length)map.uvAnimated.set(group,model.mapUvMotion);
  const animated=model.mapAnimation?Math.min(placements.length,Math.max(0,40-map.animated.size)):0;
  const useAnimation=new Set(placements.slice(0,animated));
  model.updateMatrixWorld(true);
  model.traverse(object=>{if(object.isMesh)meshes.push(object);});
  const eligible=meshes.length>0&&meshes.every(mesh=>!mesh.isSkinnedMesh&&mesh.matrixWorld.determinant()>0&&
    [mesh.material].flat().every(material=>!material.transparent));
  const instances=eligible?placements.filter(p=>!useAnimation.has(p)&&p.scale.every(x=>x>0)):[];
  const repeated=instances.length>1?new Set(instances):new Set();
  const batches=[],clones=[];
  group[sharedModel]=()=>{
    map.uvAnimated.delete(group);
    for(const mesh of batches)mesh.dispose();
    for(const object of clones){
      map.animated.get(object)?.dispose();
      map.animated.delete(object);
    }
    lease.drop();
  };
  if(repeated.size){
    const matrices=instances.map(placement=>{
      const transform=new THREE.Object3D();
      applyPlacement(transform,placement);
      transform.updateMatrix();
      return transform.matrix;
    });
    for(const template of meshes){
      const mesh=new THREE.InstancedMesh(template.geometry,template.material,matrices.length);
      const combined=matrices.map(matrix=>new THREE.Matrix4().multiplyMatrices(matrix,template.matrixWorld));
      mesh.userData.transforms=combined;
      for(const [index,matrix] of combined.entries()){
        mesh.setMatrixAt(index,matrix);
      }
      mesh.instanceMatrix.needsUpdate=true;
      mesh.computeBoundingSphere();
      batches.push(mesh);
      group.add(mesh);
    }
  }
  for(const placement of placements)if(!repeated.has(placement)){
    const motion=useAnimation.has(placement)?model.mapAnimation:null;
    const object=(motion?.model??model).clone(true);
    applyPlacement(object,placement);
    object.userData.placement=placement;
    if(motion)map.animated.set(object,cloneAnimation(motion.model,object,motion.clip));
    clones.push(object);
    group.add(object);
  }
  group.userData.refresh=()=>{
    const picks=[];
    for(const [i,placement] of instances.entries())if(placementVisible(map,placement))picks.push([i,placement]);
    for(const mesh of batches){
      mesh.count=picks.length;
      mesh.userData.instances=picks.map(([,placement])=>placement);
      for(const [index,[source]] of picks.entries())mesh.setMatrixAt(index,mesh.userData.transforms[source]);
      mesh.instanceMatrix.needsUpdate=true;
    }
    for(const object of clones)object.visible=placementVisible(map,object.userData.placement);
  };
  group.userData.refresh();
  return group;
}

async function addPlacedModels(map,draw,root,placements,counts){
  const signal=map.controller.signal;
  const animate=map.layers.motion;
  const byModel=new Map();
  for(const placement of placements){
    const id=placement.model.id;
    if(!byModel.has(id))byModel.set(id,[]);
    byModel.get(id).push(placement);
  }
  for(const [id,batch] of byModel){
    if(!draw.parent||root.parent!==draw||signal.aborted)return;
    let lease=null;
    try{
      lease=await map.modelCache.acquire(id+'|'+animate,()=>loadMapModel(batch[0].model,signal,animate));
      if(!lease)continue;
      if(!draw.parent||root.parent!==draw||signal.aborted){lease.drop();return;}
      const group=placeModelBatch(lease,batch,map);
      root.add(group);
      root.walkNavigation=null;
      view.applyWire(group);
      if(counts){
        draw.userData.placed=(draw.userData.placed??0)+batch.length;
        map.placements+=batch.length;
      }
      mapStatus(map);
    }catch(error){lease?.drop();if(error.name==='AbortError')return;}
  }
}

async function scan(){
  if(state.scanning||assetTest.running())return;
  const path=$('root').value.trim();
  if(!path){showMessage('Wybierz folder klienta');return;}
  state.scanning=true;
  $('test-assets').disabled=true;
  updateAssetNavigation();
  const busy=$('open').querySelectorAll('button,input');
  busy.forEach(element=>element.disabled=true);
  state.request++;
  stopMap();
  view?.setSubject(null);
  state.selected=null;
  bindText($('name'),'Podgląd');
  $('path').textContent='';
  $('fit').disabled=true;
  showMessage('Skanowanie plików…',()=>path);
  status('Odczyt katalogu i indeksów PAK');
  try{
    const result=await post('api/scan',{root:path}).then(r=>r.json());
    state.playerShapes=result.playerShapes??{};
    state.entries=withYoungMajin(result.entries,state.playerShapes);
    state.walkerModels=state.entries.filter(item=>item.path.toLowerCase().endsWith('.dff')&&walkerCategories.has(item.group));
    updateWalkerCategories();
    state.data=result.data??[];
    state.uvFiles=new Map(state.data.filter(entry=>entry.group==='uv-animation')
      .map(entry=>[entry.path.toLowerCase(),entry]));
    const faceTable=state.data.find(entry=>entry.path.toLowerCase()==='script/defaultitemlist.xml');
    faceLayers=faceTable?get(assetURL(faceTable.id)).then(response=>response.text()).then(readFaceLayers)
      .catch(()=>new Map()):Promise.resolve(new Map());
    studio.reset();
    studio.setEntry(null);
    state.dressedWalker=null;
    chooseWalker(defaultWalker());
    $('root').value=result.root;
    $('search').value='';
    $('diagnostics').hidden=!result.warnings?.length;
    bindText($('warnings'),()=>(result.warnings??[]).map(importWarning).join('\n'));
    renderCategories();
    filterItems();
    if(state.entries.length)showMessage('Wybierz zasób','Kliknij wpis na liście, aby otworzyć podgląd.');
    else showMessage('Brak modeli i map',()=>result.warnings?.length?importWarning(result.warnings[0]):
      t('Wskaż rozpakowany folder klienta z plikami PAK. Szczegóły możesz zapisać przyciskiem „Zapisz log”.'));
    status(()=>t('Paczki: {0} · Zasoby: {1}',number(result.packs),number(result.entries.length)));
  }catch(error){
    diagnose('błąd interfejsu','Skanowanie · '+error.message);
    showMessage('Błąd skanowania',error.message);
    status('Sprawdź ścieżkę folderu.');
  }finally{
    state.scanning=false;
    $('test-assets').disabled=!state.entries.length;
    updateAssetNavigation();
    busy.forEach(element=>element.disabled=false);
  }
}

$('open').addEventListener('submit',event=>{event.preventDefault();void scan();});
$('browse').addEventListener('click',async ()=>{
  $('browse').disabled=true;
  let root='';
  try{({root}=await post('api/browse').then(r=>r.json()));}
  catch(error){status(error.message);}
  finally{$('browse').disabled=false;}
  if(root){$('root').value=root;void scan();}
});
$('search').addEventListener('input',filterItems);
$('prev').addEventListener('click',()=>{state.page--;renderItems();});
$('next').addEventListener('click',()=>{state.page++;renderItems();});
$('asset-prev').addEventListener('click',()=>stepAsset(-1));
$('asset-next').addEventListener('click',()=>stepAsset(1));
document.addEventListener('keydown',event=>{
  if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
  if(event.defaultPrevented||event.repeat||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||
    event.target.isContentEditable||event.target.closest?.('input,textarea,select,dialog')||
    walkerDialog.open||$('studio-dialog').open||state.walking||state.walkRequest||state.fly)return;
  if(stepAsset(event.key==='ArrowRight'?1:-1))event.preventDefault();
});
$('fit').addEventListener('click',()=>{
  resetWalk();
  state.fly=false;
  if(!$('camera').hidden)updateNavigation();
  const map=state.map;
  if(map?.overview){
    if(map.overview.objectsOnly||map.fullDetail)fitMap(map);
    else {
      stream(map,-1);
      view.fit(map.overview.mesh,true);
    }
  }else view?.fit(state.effectBounds??undefined);
});
function fitMap(map){
  const bounds=new THREE.Box3();
  if(!map.overview.objectsOnly)bounds.expandByObject(map.overview.mesh);
  for(const field of map.ready.values())bounds.expandByObject(field.userData.objects);
  view.fit(bounds.isEmpty()?map.overview.mesh:bounds,true);
}
function jumpToField(){
  const map=state.map,id=$('field-number').valueAsNumber;
  if(!map?.overview)return;
  const field=map.overview.centers.get(id);
  if(!field){status('To pole nie zawiera terenu do pokazania.');return;}
  resetWalk();
  state.fly=false;
  updateNavigation();
  view.lookAtPoint(field.point,map.config.fieldSize*1.65);
  stream(map,id);
}
$('jump').addEventListener('click',jumpToField);
$('field-number').addEventListener('keydown',event=>{
  if(event.key==='Enter'){event.preventDefault();jumpToField();}
});
$('stage').addEventListener('dblclick',event=>{
  const map=state.map;
  if(!map||state.walking||state.walkRequest||toolsPanel.isInspecting()||event.target.tagName!=='CANVAS')return;
  if(map.bsp){
    const hit=view.intersections(map.bsp,event,true)[0]?.point;
    if(hit){
      map.spawnPoint=hit;
      status('Wybrano miejsce startu spaceru.');
    }
    return;
  }
  if(!map.overview||state.fly)return;
  const hit=map.overview.objectsOnly?view.intersections(map.subject,event,true)
    .find(intersection=>intersection.object!==map.overview.mesh)?.point:view.pick(map.overview.mesh,event);
  if(!hit)return;
  if(map.overview.objectsOnly)map.spawnPoint=hit;
  view.lookAtPoint(hit,map.config.fieldSize*1.65);
  const next=fieldAt(map.config,hit);
  if(next!==map.center)stream(map,next);
});
$('walk').addEventListener('click',()=>void toggleWalk());
$('quality').addEventListener('change',()=>view?.setQuality($('quality').value));
$('camera').addEventListener('click',()=>{
  resetWalk();
  const map=state.map;
  if(!state.fly&&map?.overview&&(!map.overview.centers.has(map.center))){
    const id=map.overview.startingField;
    view.lookAtPoint(map.overview.centers.get(id).point,map.config.fieldSize*1.1);
    stream(map,id);
  }
  state.fly=!state.fly;
  updateNavigation();
  if(state.fly)view.focusCanvas();
});
for(const [id,method] of [['grid','setGrid'],['wire','setWire']]){
  $(id).addEventListener('click',()=>{
    const enabled=$(id).getAttribute('aria-pressed')!=='true';
    $(id).setAttribute('aria-pressed',String(enabled));
    view?.[method](enabled);
  });
}
const stage=$('stage');
function exitWindowFullscreen(){
  if(!stage.classList.contains('full-window'))return;
  stage.classList.remove('full-window');
  $('full').focus();
}
$('full').addEventListener('click',async ()=>{
  if(document.fullscreenElement){await document.exitFullscreen();return;}
  if(stage.classList.contains('full-window')){exitWindowFullscreen();return;}
  try{await stage.requestFullscreen();}
  catch{
    stage.classList.add('full-window');
    $('exit-full').focus();
  }
});
$('exit-full').addEventListener('click',exitWindowFullscreen);
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||walkerDialog.open||event.target.closest?.('dialog'))return;
  if(walkerFilters.open){
    walkerFilters.open=false;
    walkerFilters.querySelector('summary').focus();
    return;
  }
  if($('studio-dialog').open){$('studio-dialog').close();return;}
  if(stage.classList.contains('full-window'))exitWindowFullscreen();
  else if(state.walking&&!document.fullscreenElement)void toggleWalk();
});
$('exit').addEventListener('click',async ()=>{
  try{await post('api/exit');showMessage('Zamykanie programu…');}
  catch(error){status(error.message);}
});
renderCategories();
filterItems();
updateWalkerCategories();
