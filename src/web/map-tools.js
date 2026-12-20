import * as THREE from './three.module.min.js';
import {bindText,t} from './i18n.js';

const $=id=>document.getElementById(id);
const layers=['terrain','water','objects','technical','npcs','mobs','motion'];
const panel=$('map-panel');
const coords=p=>p.map(value=>value.toFixed(2)).join(', ');
const point=p=>Array.isArray(p)&&p.length===3&&p.every(value=>Number.isFinite(value)&&Math.abs(value)<1e6);
const placementKey=/^\d+:[0-9]+:[a-f0-9]{8}$/;

export function placementId(field,placement){
  const signature=JSON.stringify([placement.model.path.toLowerCase(),placement.position,placement.rotation,placement.scale]);
  let hash=2166136261;
  for(let i=0;i<signature.length;i++)hash=Math.imul(hash^signature.charCodeAt(i),16777619);
  return field+':'+placement.offset+':'+(hash>>>0).toString(16).padStart(8,'0');
}

export function createMapProject(){
  return {hidden:new Set(),undo:[],redo:[],bookmarks:[],spawns:[],selected:null};
}

export function placementVisible(map,placement){
  const layer=placement.actorGroup;
  if(layer==='npcs'||layer==='mobs')return map.layers[layer];
  return !map.project.hidden.has(placement.key)&&(!placement.technical||map.layers.technical);
}

export function readLayerVisibility(){
  return Object.fromEntries(layers.map(layer=>[layer,$('layer-'+layer).checked]));
}

export function downloadFile(data,name){
  const anchor=document.createElement('a');
  const url=URL.createObjectURL(data);
  anchor.href=url;
  anchor.download=name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
}

export function mapTools({getMap,view,refresh,goTo,importSpawns}){
  let inspecting=false,start=null;
  const message=(text,...args)=>bindText($('map-tool-status'),text,...args);
  function refreshControls(){
    const project=getMap()?.project;
    const picked=project?.selected;
    bindText($('picked-object'),()=>picked?
      [picked.model.path,t('Pole {0}',picked.field),coords(picked.position),
        picked.actor&&'ID '+picked.actor,picked.technical&&t('model techniczny według nazwy')].filter(Boolean).join(' · '):
      t('Kliknij „Wybierz obiekt”, a następnie model na mapie.'));
    $('remove-object').disabled=!picked?.key||project.hidden.has(picked.key);
    $('undo-edit').disabled=!project?.undo.length;
    $('redo-edit').disabled=!project?.redo.length;
  }
  function inspect(value){
    inspecting=value;
    $('inspect').setAttribute('aria-pressed',String(value));
  }
  function setOpen(open){
    panel.hidden=!open;
    $('map-tools').setAttribute('aria-expanded',String(open));
    if(!open)inspect(false);
  }
  function renderBookmarks(){
    const bookmarks=getMap()?.project.bookmarks??[];
    const options=$('bookmarks').options;
    options.length=1;
    for(const [index,entry] of bookmarks.entries())options.add(new Option(entry.name,String(index)));
    $('remove-bookmark').disabled=true;
  }
  function show(available){
    $('map-tools').hidden=!available;
    setOpen(false);
    refreshControls();
    renderBookmarks();
    message('');
  }
  function editModeAllowed(event){
    return inspecting&&getMap()?.overview&&event.target.tagName==='CANVAS'&&event.button===0;
  }
  $('stage').addEventListener('pointerdown',event=>{
    start=editModeAllowed(event)?[event.clientX,event.clientY]:null;
  });
  $('stage').addEventListener('pointerup',event=>{
    if(!start||!editModeAllowed(event)||Math.hypot(event.clientX-start[0],event.clientY-start[1])>5)return;
    const map=getMap();
    let picked=null;
    for(const [field,draw] of map.ready){
      for(const source of [draw.userData.objects,draw.userData.entities]){
        if(!source?.visible)continue;
        for(const hit of view.intersections(source,event,true)){
          if(picked&&hit.distance>=picked.distance)break;
          if(!hit.object.visible)continue;
          const instance=hit.object.userData.instances?.[hit.instanceId];
          let object=hit.object;
          while(object!==source&&!object.userData.placement)object=object.parent;
          if(!object.visible)continue;
          const placement=instance??object.userData.placement;
          if(placement)picked={...placement,field,distance:hit.distance};
          if(picked)break;
        }
      }
    }
    map.project.selected=picked;
    refreshControls();
    message(picked?'':'Przybliż teren i kliknij widoczny obiekt, NPC lub moba.');
  });
  $('map-tools').addEventListener('click',()=>setOpen(panel.hidden));
  $('inspect').addEventListener('click',()=>inspect(!inspecting));
  for(const layer of layers)$('layer-'+layer).addEventListener('change',()=>{
    const map=getMap();
    if(map){map.layers=readLayerVisibility();refresh(map);}
  });
  function changeHidden(map,key,hidden){
    if(hidden)map.project.hidden.add(key);
    else map.project.hidden.delete(key);
    refresh(map);
    refreshControls();
  }
  $('remove-object').addEventListener('click',()=>{
    const map=getMap(),key=map?.project.selected?.key;
    if(!key||map.project.hidden.has(key))return;
    map.project.undo.push(key);
    map.project.redo.length=0;
    changeHidden(map,key,true);
    message('Obiekt ukryty w projekcie.');
  });
  for(const [id,reverse] of [['undo-edit',false],['redo-edit',true]])$(id).addEventListener('click',()=>{
    const map=getMap();
    if(!map)return;
    const {undo,redo}=map.project;
    const [source,dest]=reverse?[redo,undo]:[undo,redo];
    if(!source.length)return;
    const key=source.pop();
    dest.push(key);
    changeHidden(map,key,reverse);
    message('');
  });
  $('save-map').addEventListener('click',()=>{
    const map=getMap();
    if(!map)return;
    const data={format:'dbo-viewer-map-1',world:map.world,hidden:[...map.project.hidden],bookmarks:map.project.bookmarks,
      spawns:map.project.spawns};
    downloadFile(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),map.world+'.dbo-map.json');
    message('Zapisano plik projektu.');
  });
  $('open-map').addEventListener('click',()=>$('map-file').click());
  $('open-spawns').addEventListener('click',()=>$('spawn-file').click());
  $('map-file').addEventListener('change',async event=>{
    const file=event.target.files[0],map=getMap();
    event.target.value='';
    if(!file||!map)return;
    try{
      if(file.size>20<<20)throw new Error('Zbyt duży plik projektu.');
      const data=JSON.parse(await file.text());
      if(getMap()!==map)return;
      if(data.format!=='dbo-viewer-map-1'||data.world!==map.world)throw new Error('Projekt dotyczy innej mapy lub nieznanego formatu.');
      if(!Array.isArray(data.hidden)||!data.hidden.every(key=>typeof key==='string'&&placementKey.test(key))||
        !Array.isArray(data.bookmarks)||!data.bookmarks.every(item=>point(item?.point)&&typeof item.name==='string'&&item.name.length<=100)||
        !Array.isArray(data.spawns))throw new Error('Nieprawidłowe dane projektu.');
      const count=await importSpawns(map,data.spawns,true);
      if(getMap()!==map)return;
      const project=map.project;
      project.hidden=new Set(data.hidden);
      project.bookmarks=data.bookmarks;
      project.undo=[];
      project.redo=[];
      project.selected=null;
      renderBookmarks();
      refreshControls();
      refresh(map);
      message('Wczytano projekt. Ukryte obiekty: {0} · Rozmieszczenia: {1}',project.hidden.size,count);
    }catch(error){if(getMap()===map)message(error.message);}
  });
  $('spawn-file').addEventListener('change',async event=>{
    const files=[...event.target.files],map=getMap();
    event.target.value='';
    if(!files.length||!map)return;
    try{
      const count=await importSpawns(map,files);
      if(getMap()!==map)return;
      refresh(map);
      message('Wczytane pozycje NPC i mobów: {0}',count);
    }catch(error){if(getMap()===map)message(error.message);}
  });
  $('bookmark').addEventListener('click',()=>{
    const map=getMap();
    if(!map)return;
    const position=view.navigationPoint().toArray();
    const name=window.prompt(t('Nazwa miejsca'),coords(position))?.trim().slice(0,100);
    if(!name)return;
    map.project.bookmarks.push({name,point:position});
    renderBookmarks();
    message('Miejsce dodane do projektu.');
  });
  $('bookmarks').addEventListener('change',()=>{
    const value=$('bookmarks').value;
    $('remove-bookmark').disabled=value==='';
    const mark=value===''?null:getMap()?.project.bookmarks[Number(value)];
    if(mark)goTo(new THREE.Vector3().fromArray(mark.point));
  });
  $('remove-bookmark').addEventListener('click',()=>{
    const value=$('bookmarks').value;
    if(value==='')return;
    getMap()?.project.bookmarks.splice(Number(value),1);
    renderBookmarks();
    message('');
  });
  $('screenshot').addEventListener('click',async ()=>{
    const map=getMap();
    if(!map)return;
    const png=await view.screenshot();
    if(png)downloadFile(png,map.world+'.png');
  });
  return {show,isInspecting:()=>inspecting};
}
