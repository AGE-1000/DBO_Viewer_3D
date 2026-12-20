import * as THREE from './three.module.min.js';
import {release} from './viewport.js';
import {downloadFile} from './map-tools.js';
import {bindText,t} from './i18n.js';
import {applySkinProportions} from './player-models.js';

const $=id=>document.getElementById(id);
const clothing=['armour','pants','gloves','boots','costume'];
export const slotLabels={body:'Postać',armour:'Góra stroju',pants:'Spodnie',gloves:'Rękawice',boots:'Buty',
  costume:'Kostium',weapon:'Broń',back:'Plecy',aura:'Aura / efekt',vehicle:'Pojazd'};
const slotList=Object.keys(slotLabels).filter(key=>key!=='body');
const modelGroups=['players','npcs','mobs','characters'];
const names={
  armour:/^(?:j|jacket|shirt|chest|top)$/,
  pants:/^(?:p|pants|trousers|legs)$/,
  gloves:/^(?:g|glv|glove|gloves|gauntlets?)$/,
  boots:/^(?:b|s|boot|boots|shoe|shoes|feet)$/,
  costume:/^(?:cos|costume|dogi)$/
};
const anchors={
  weapon:/(?:rhand|handr|righthand|rweapon|weaponr)$/,
  back:/(?:equipback|itemback|spine2)$/,
  gloves:/(?:rhand|handr|righthand)$/,
  boots:/(?:rfoot|footr|rightfoot)$/,
  pants:/(?:pelvis|hips)$/,
  armour:/(?:spine2|chest)$/,
  costume:/(?:pelvis|hips)$/
};
const seatPattern=/(?:seat|rider|ridepoint|mountpoint|passenger|attachchar)/;
const simplify=name=>name.toLowerCase().replace(/[^a-z0-9]/g,'');
const isEff=entry=>entry.group==='effects'&&/\.eff#/i.test(entry.path);

export function equipmentType(entry){
  if(entry.group==='vehicles')return {slot:'vehicle'};
  if(entry.group==='effects')return {slot:'aura'};
  if(entry.group==='quest')return {slot:'back'};
  const path=entry.path.toLowerCase();
  const tokens=entry.name.toLowerCase().replace(/\.dff$/,'').split(/[_-]/);
  for(let i=1;i<tokens.length;i++){
    const slot=Object.keys(names).find(key=>names[key].test(tokens[i]));
    if(!slot)continue;
    const variant=i>=2&&/^[hmn]$/.test(tokens[i+1])&&/^[mfo]$/.test(tokens[i+2]);
    const inArmour=/armor|armour|costume|dogi/.test(path)||tokens[0]==='a';
    if(variant||inArmour||tokens[i].length>1&&slot!=='costume'){
      const family=tokens.map((part,index)=>index===i?'*':part).join('_');
      return {slot,family};
    }
  }
  if(/\/mesh_weapon|(?:^|\/)w_/.test(path))return {slot:'weapon'};
  if(/costume|dogi|_cos_/.test(path))return {slot:'costume'};
  if(/backpack|_back_|wing|cape/.test(path))return {slot:'back'};
  if(/armor|armour|dress/.test(path))return {slot:'armour'};
  return {slot:'item'};
}

function bodySkin(body,item){
  const rig=body.animationRig,from=item.animationRig;
  if(!rig||!from)return false;
  const meshes=[];
  item.traverse(mesh=>{if(mesh.isSkinnedMesh)meshes.push(mesh);});
  if(!meshes.length)return false;
  const available=new Map(rig.ids.map((id,index)=>[id,rig.bones[index]]));
  const names=new Map([...from.named].map(([name,bone])=>[bone,name]));
  const namedBones=new Set(rig.named.values());
  const bones=from.ids.map((id,i)=>{
    const name=names.get(from.bones[i]),matched=available.get(id);
    return rig.named.get(name)??(!name||!namedBones.has(matched)?matched:undefined);
  });
  for(const mesh of meshes){
    const weights=mesh.geometry.getAttribute('skinWeight').array;
    const indices=mesh.geometry.getAttribute('skinIndex').array;
    for(let i=0;i<weights.length;i++){
      if(weights[i]>0&&!bones[indices[i]])throw new Error('Szkielet tego stroju nie pasuje do postaci.');
    }
  }
  // Extra unweighted nodes in the donor rig do not participate in skinning.
  const mapped=bones.map(bone=>bone??rig.bones[0]);
  for(const mesh of meshes){
    const inverse=applySkinProportions(mapped,mesh.skeleton.boneInverses);
    mesh.skeleton.dispose();
    mesh.bind(new THREE.Skeleton(mapped,inverse),new THREE.Matrix4());
  }
  return true;
}

function riderRoot(body){
  if(!body.riderRoot){
    const root=new THREE.Group();
    root.name='Rider';
    root.add(...body.children.slice());
    root.updateMatrixWorld(true);
    body.riderBounds=new THREE.Box3().setFromObject(root);
    body.riderRoot=root;
    body.add(root);
  }
  return body.riderRoot;
}
function attach(body,gear,slot){
  const rider=riderRoot(body);
  if(clothing.includes(slot)&&bodySkin(body,gear)){rider.add(gear);return false;}
  if(slot==='aura'){rider.add(gear);return false;}
  if(slot==='vehicle'){
    if(body.userData.youngPlayer)gear.scale.divide(body.scale);
    body.add(gear);
    const seat=[...gear.modelFrames??[]].find(([name])=>seatPattern.test(simplify(name)))?.[1];
    if(seat){
      rider.position.setFromMatrixPosition(seat);
      if(body.userData.youngPlayer)rider.position.multiply(gear.scale);
      rider.position.y-=body.riderBounds.min.y+body.riderBounds.getSize(new THREE.Vector3()).y*.44;
    }else{
      const box=new THREE.Box3().setFromObject(gear),size=box.getSize(new THREE.Vector3());
      box.getCenter(rider.position);
      rider.position.y=box.max.y-body.riderBounds.min.y-size.y*.18;
    }
    return !seat;
  }
  const rig=body.animationRig;
  const eyewear=slot==='costume'&&[...gear.modelFrames.keys()].some(name=>/glasses|(?:^|_)gls(?:_|$)/.test(name));
  const socketName={weapon:'nullrhand',back:'nullback'}[slot]??(eyewear?'nulleye':null);
  const socket=socketName&&rig?.named.get(socketName);
  if(socket){
    socket.add(gear);
    return false;
  }
  const bone=[...rig?.named??[]].find(([name])=>anchors[slot]?.test(simplify(name)))?.[1];
  if(bone){
    const grip=[...gear.modelFrames??[]].find(([name])=>/(?:grip|weaponpivot|attachpoint)/.test(simplify(name)))?.[1];
    if(grip)gear.applyMatrix4(grip.clone().invert());
    else {
      const bounds=new THREE.Box3().setFromObject(gear);
      if(!bounds.isEmpty()&&!bounds.clone().expandByScalar(bounds.getSize(new THREE.Vector3()).length()*.2).containsPoint(new THREE.Vector3())){
        gear.position.sub(bounds.getCenter(new THREE.Vector3()));
      }
    }
    bone.add(gear);
    return slot==='weapon'||slot==='back';
  }
  const bounds=body.riderBounds,size=bounds.getSize(new THREE.Vector3()),center=bounds.getCenter(new THREE.Vector3());
  const local=new THREE.Group();
  local.position.copy(center);
  const height={armour:.72,pants:.42,costume:.52,gloves:.58,weapon:.56,boots:.08,back:.68};
  local.position.y=bounds.min.y+size.y*(height[slot]??.5);
  if(['weapon','gloves','boots'].includes(slot))local.position.x+=size.x*(slot==='boots'?.18:.36);
  if(slot==='back')local.position.z=bounds.min.z-size.z*.07;
  const gearBox=new THREE.Box3().setFromObject(gear);
  if(!gearBox.isEmpty())gear.position.sub(gearBox.getCenter(new THREE.Vector3()));
  rider.add(local);
  local.add(gear);
  gear.equipmentAnchor=local;
  return true;
}
function removeGear(gear){
  gear.equipmentAnchor?.removeFromParent();
  gear.removeFromParent();
  release(gear);
}

export function equipmentSetup({entries,chooseBody,selectWalker,loadModel,loadAura,onUpdate}){
  const dialog=$('studio-dialog'),status=text=>bindText($('studio-status'),text);
  let bodyEntry=null,outfit={},index=[],byPath=new Map(),knownEntries=null;
  const selectors=new Map();
  for(const [slot,label] of Object.entries(slotLabels)){
    const row=document.createElement('label'),title=document.createElement('span'),select=document.createElement('select');
    bindText(title,label);
    select.id='studio-'+slot;
    row.append(title,select);
    $('studio-selects').append(row);
    selectors.set(slot,select);
    select.addEventListener('change',()=>{
      const entry=byPath.get(select.value);
      if(slot==='body'){
        if(entry){bodyEntry=entry;void chooseBody(entry);}
        return;
      }
      if(entry){
        outfit[slot]=entry;
        if($('studio-auto-set').checked){
          const {family}=equipmentType(entry);
          if(family)for(const match of index){
            if(clothing.includes(match.slot)&&match.family===family&&!outfit[match.slot]){
              outfit[match.slot]=match.entry;
            }
          }
        }
      }else delete outfit[slot];
      syncSelection();
      onUpdate();
    });
    select.addEventListener('wheel',event=>{
      if(!event.deltaY||event.ctrlKey||select.options.length<2)return;
      event.preventDefault();
      const next=Math.max(slot==='body'?1:0,Math.min(select.options.length-1,select.selectedIndex+Math.sign(event.deltaY)));
      if(next===select.selectedIndex)return;
      select.selectedIndex=next;
      select.dispatchEvent(new Event('change',{bubbles:true}));
    },{passive:false});
  }
  function syncSelection(){
    for(const [slot,select] of selectors){
      const selected=slot==='body'?bodyEntry:outfit[slot];
      select.value=selected?.path??'';
      if(selected&&select.selectedIndex<0)select.add(new Option(selected.name,selected.path,false,true),1);
    }
    $('studio-use').disabled=!bodyEntry;
    $('studio-save').disabled=!bodyEntry;
  }
  function render(){
    const assets=entries();
    if(knownEntries!==assets){
      knownEntries=assets;
      index=assets.filter(entry=>isEff(entry)||(/\.dff$/i.test(entry.path)&&
        [...modelGroups,'items','quest','effects','vehicles'].includes(entry.group))).map(entry=>({
        entry,...(modelGroups.includes(entry.group)?{slot:'body'}:equipmentType(entry))
      }));
      byPath=new Map(index.map(({entry})=>[entry.path,entry]));
    }
    const query=$('studio-search').value.trim().toLowerCase();
    for(const [slot,select] of selectors){
      const all=$('studio-all').checked;
      const matches=index.filter(({entry,slot:type})=>(type===slot||(
        all&&slot!=='body'&&['items','quest'].includes(entry.group)&&slot!=='aura'&&slot!=='vehicle'
      ))&&(!query||entry.path.toLowerCase().includes(query)));
      const options=matches.map(({entry})=>new Option(entry.name,entry.path));
      const empty=new Option('','');
      bindText(empty,slot==='body'?'Wybierz postać':'Brak');
      select.replaceChildren(empty,...options);
    }
    syncSelection();
  }
  $('studio').addEventListener('click',()=>{
    status('');
    render();
    if(!dialog.open)dialog.show();
    $('studio-search').focus();
  });
  $('studio-close').addEventListener('click',()=>dialog.close());
  $('studio-search').addEventListener('input',render);
  $('studio-all').addEventListener('change',render);
  $('studio-use').addEventListener('click',()=>{
    if(bodyEntry){selectWalker(bodyEntry);dialog.close();}
  });
  $('studio-save').addEventListener('click',()=>{
    if(!bodyEntry)return;
    const data={format:'dbo-viewer-outfit-1',body:bodyEntry.path,gear:Object.fromEntries(slotList.filter(slot=>outfit[slot]).map(slot=>[slot,outfit[slot].path]))};
    downloadFile(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),'dbo-zestaw.json');
  });
  $('studio-open').addEventListener('click',()=>$('studio-file').click());
  $('studio-file').addEventListener('change',async event=>{
    const file=event.target.files[0];
    event.target.value='';
    if(!file)return;
    try{
      if(file.size>64<<10)throw new Error('Zbyt duży plik zestawu.');
      const data=JSON.parse(await file.text());
      if(data.format!=='dbo-viewer-outfit-1'||typeof data.body!=='string'||!data.gear||typeof data.gear!=='object'){
        throw new Error('Nieznany format zestawu.');
      }
      const models=new Map(entries().map(item=>[item.path,item]));
      const body=models.get(data.body);
      if(!body||!modelGroups.includes(body.group))throw new Error('Modelu postaci z zestawu nie ma w tym katalogu.');
      outfit={};
      const missing=[];
      for(const slot of slotList){
        if(!data.gear[slot])continue;
        const entry=models.get(data.gear[slot]);
        const allowed=slot==='vehicle'?['vehicles']:slot==='aura'?['effects']:['items','quest'];
        if(entry&&allowed.includes(entry.group))outfit[slot]=entry;
        else missing.push(slotLabels[slot]);
      }
      bodyEntry=body;
      await chooseBody(body);
      render();
      status(()=>missing.length?t('Brak modeli w katalogu · {0}',missing.map(label=>t(label)).join(', ')):t('Zestaw wczytany.'));
    }catch(error){status(error.message);}
  });
  return {
    message:status,
    setEntry(item){
      bodyEntry=item&&modelGroups.includes(item.group)?item:null;
      $('studio').hidden=!bodyEntry&&entries().length===0;
      if(dialog.open)render();
    },
    reset(){outfit={};bodyEntry=null;},
    hasVehicle:()=>Boolean(outfit.vehicle),
    async apply(body,signal,gpuDDS,{exporting=false,preview=false}={}){
      body.equipment??={};
      const report=[];
      const desired={...outfit};
      for(const slot of slotList){
        const previous=body.equipment[slot],entry=desired[slot];
        if(previous?.entry===entry)continue;
        if(!entry){
          if(previous){
            removeGear(previous.gear);
            delete body.equipment[slot];
            if(slot==='vehicle')body.riderRoot.position.set(0,0,0);
          }
          continue;
        }
        const aura=slot==='aura'&&isEff(entry);
        if(aura&&exporting){
          report.push([slotLabels[slot],'Podgląd aury EFF jest dostępny w Viewerze.']);
          continue;
        }
        let gear;
        try{
          const effect=aura?await loadAura(entry,signal):null;
          gear=effect?.scene??await loadModel(entry,signal,clothing.includes(slot),gpuDDS);
          if(signal?.aborted)return report;
          if(effect&&!effect.rendered)throw new Error('Brak obsługiwanych warstw EFF z dostępnymi zasobami.');
          if(gear.textureInfo?.missingNames?.size){
            report.push([slotLabels[slot],'Brakujące tekstury: '+[...gear.textureInfo.missingNames].join(', ')]);
          }
          const estimated=attach(body,gear,slot);
          let animate;
          if(effect){
            body.riderBounds.getCenter(gear.position);
            gear.position.y=body.riderBounds.min.y;
            let time=0;
            animate=delta=>{
              time=(time+delta)%effect.duration;
              effect.update(time);
            };
            if(effect.missing||effect.unsupported)report.push([slotLabels[slot],'Część warstw aury EFF jest niedostępna.']);
          }
          if(previous)removeGear(previous.gear);
          body.equipment[slot]={gear,entry,animate};
          gear=null;
          if(estimated)report.push([slotLabels[slot],'pozycja przybliżona']);
        }catch(error){
          if(!signal?.aborted){
            report.push([slotLabels[slot],error.message]);
            if(preview&&outfit[slot]===entry){
              if(previous)outfit[slot]=previous.entry;
              else delete outfit[slot];
              if(dialog.open)syncSelection();
            }
          }
        }
        finally{if(gear)release(gear);}
      }
      return report;
    }
  };
}
