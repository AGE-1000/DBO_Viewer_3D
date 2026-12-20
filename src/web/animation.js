import * as THREE from './three.module.min.js';

export class HAnimSkeletonMismatch extends Error {
  constructor(){super('Animacja została zapisana dla innego szkieletu.');}
}

export function readHAnim(buffer,bones,name,{stationary=false}={}){
  const view=new DataView(buffer);
  if(view.byteLength<32||view.getUint32(0,true)!==27||view.getUint32(12,true)!==0x100||view.getUint32(16,true)!==1){
    throw new Error('Ten plik nie zawiera obsługiwanej animacji RenderWare HAnim.');
  }
  const count=view.getUint32(20,true),duration=view.getFloat32(28,true);
  const bytes=32+count*36;
  if(!count||count>200000||bytes>view.byteLength||!Number.isFinite(duration)||duration<=0){
    throw new Error('Nieprawidłowa długość animacji ANM.');
  }
  const channels=bones.map(()=>({times:[],positions:[],rotations:[]}));
  const owners=new Uint16Array(count);
  for(let i=0;i<count;i++){
    const p=32+i*36,t=view.getFloat32(p,true);
    const previous=view.getInt32(p+32,true)/36;
    const start=i<bones.length;
    if((start&&t!==0)||(!start&&(!Number.isInteger(previous)||previous<0||previous>=i||t<=0||t>duration+.001))){
      throw new HAnimSkeletonMismatch();
    }
    const owner=owners[i]=start?i:owners[previous];
    const channel=channels[owner];
    if(!Number.isFinite(t)||t<=(channel.times.at(-1)??-1))throw new Error('Nieprawidłowa kolejność klatek animacji.');
    const values=Array.from({length:7},(_,index)=>view.getFloat32(p+4+index*4,true));
    if(!values.every(Number.isFinite))throw new Error('Nieprawidłowe transformacje animacji.');
    const [x,y,z,w,tx,ty,tz]=values;
    const translation=bones[owner].userData?.translationScale;
    const px=translation?tx*translation[0]:tx,py=translation?ty*translation[1]:ty,pz=translation?tz*translation[2]:tz;
    channel.times.push(t);
    const fixed=stationary&&owner===0&&!start;
    channel.positions.push(fixed?channel.positions[0]:px,py,fixed?channel.positions[2]:pz);
    const q=new THREE.Quaternion(x,y,z,w).normalize();
    channel.rotations.push(q.x,q.y,q.z,q.w);
  }
  if(channels.some(channel=>channel.times.length<2))throw new Error('Brakuje klatek dla części szkieletu.');
  const tracks=channels.flatMap((channel,index)=>{
    const target=bones[index].uuid;
    return [
      new THREE.VectorKeyframeTrack(target+'.position',channel.times,channel.positions),
      new THREE.QuaternionKeyframeTrack(target+'.quaternion',channel.times,channel.rotations)
    ];
  });
  return new THREE.AnimationClip(name,duration,tracks);
}

const basename=value=>value.toLowerCase().split('/').at(-1).replace(/\.[a-z0-9]+$/,'');
const playerPrefixes={
  a_hum_m_ad:'a_hum_m',a_hum_f_ad:'a_hum_f',a_hch_h_m:'a_hum_m',a_hch_h_f:'a_hum_f',
  a_maj_m_f_ad:'a_maj_f',a_maj_m_m:'a_maj_m',a_mch_m_m:'a_maj_m',a_mch_m_f:'a_maj_f',a_nam_ad:'a_nam'
};
const roles={
  idle:[/(?:^|[_-])nml_idle_01\.anm$/i,/(?:^|[_-])(?:stand|idle(?:_?\d+)?)\.anm$/i],
  // MOVE_FRONT is a floating dash in the original player animation sets.
  walk:[/(?:^|[_-])(?:front[_ -]?walk|walk[_ -]?(?:front|forward)|walk)(?:_(?:ad|ch))?\.anm$/i],
  run:[/(?:^|[_-])(?:front[_ -]?run|run[_ -]?(?:front|forward))(?:_(?:ad|ch))?\.anm$/i,/(?:^|[_-])(?:nml_run|nim_run|run)\.anm$/i],
  fly:[/(?:^|[_-])fly_move_front\.anm$/i,/(?:^|[_-])(?:fly_(?:forward|foward)_01|fly|flight)\.anm$/i],
  hover:[/(?:^|[_-])stand_floating(?:_?\d+)?\.anm$/i,/(?:^|[_-])(?:fly_idle|hover)\.anm$/i]
};
export function animationCandidates(files,role){
  const ground=role==='idle'||role==='walk'||role==='run';
  const motion=entry=>entry.motion??entry.name;
  const eligible=files.filter(entry=>!/(?:^|[_-])(?:bike|btl|swim|sit|jump|idle_run|hurt)(?=[_.-])/i.test(motion(entry))&&
    (!ground||!/(?:^|[_-])(?:fly(?:ing)?|flight|float(?:ing)?|hover|air(?:borne)?)\d*(?=[_.-])/i.test(motion(entry))));
  const candidates=roles[role].flatMap(pattern=>eligible.filter(entry=>pattern.test(motion(entry))));
  if(role==='hover'){
    // Older clients have a looping airborne pose from the jump animation.
    candidates.push(...files.filter(entry=>/(?:^|[_-])jump_hover\.anm$/i.test(motion(entry))));
  }
  return [...new Set(candidates)];
}

const animationIndexes=new WeakMap();
function animationIndex(entries){
  if(animationIndexes.has(entries))return animationIndexes.get(entries);
  const index=new Map();
  for(const entry of entries){
    if(entry.group!=='animation')continue;
    const name=basename(entry.path);
    const keys=[...name.matchAll(/[_-]/g)].map(match=>name.slice(0,match.index));
    keys.push(name);
    for(const key of keys){
      if(!index.has(key))index.set(key,[]);
      index.get(key).push({entry,name});
    }
  }
  animationIndexes.set(entries,index);
  return index;
}

export function matchingAnimations(model,entries){
  const name=basename(model.path);
  const base=name.replace(/_(?:skin|base|body)$/, '');
  const npcOrMob=['npcs','mobs'].includes(model.group);
  // The four Crisis Super Majin variants share the female adult Majin's 57-node hierarchy.
  const superMajin=/^a_super_majin_[fm]_m(?:mi|wo)$/.test(base);
  const player=model.group==='players'?(playerPrefixes[base]??
    (superMajin?'a_maj_f':/^a_n(?:am|ch)_n_o_s[1-5]$/.test(base)?'a_nam':null)):null;
  const variant=npcOrMob?base.match(/^(.*)([_-][a-z])(\d+)(?:_\d+)?$/):null;
  const family=variant?.[1];
  const numberedModel=variant?variant[1]+variant[2]+variant[3]:null;
  const generic=variant?variant[1]+variant[2]:npcOrMob&&/[a-z][1-5]$/.test(base)?base.slice(0,-1):null;
  const sibling=generic?generic+'1':null;
  const youngHuman=model.group==='players'?base.match(/^a_hch_h_([mf])$/)?.[1]:null;
  const youngPrefix=youngHuman?'a_hch_'+youngHuman:
    model.group==='players'&&/^a_nch_n_o_s\d+$/.test(base)?'a_nch':null;
  const referenceActor=base==='e_pos_a1'?'e_pos':null;
  const prefixes=[...new Set([base,numberedModel,youngPrefix,player,generic,sibling,referenceActor,family].filter(Boolean))];
  const matched=new Map();
  const index=animationIndex(entries);
  for(const [rank,prefix] of prefixes.entries()){
    for(const {entry,name} of index.get(prefix)??[]){
      if(model.group==='objects'&&/^character\/animation/i.test(entry.path))continue;
      const motion=name.slice(prefix.length+1);
      if(prefix===family&&/^[a-z]\d+(?:[_-]|$)/.test(motion))continue;
      const score=rank*2+Number(!entry.path.toLowerCase().startsWith('character/animation'));
      const previous=matched.get(name);
      if(!previous||score<previous.score){
        matched.set(name,{entry:{...entry,motion:motion+'.anm'},score});
      }
    }
  }
  return [...matched.values()].sort((a,b)=>a.score-b.score).map(match=>match.entry);
}

export function cloneAnimation(model,object,clip){
  const objects=new Map(),ids=new Map(),skeletons=[];
  function collect(original,copy){
    objects.set(original,copy);
    ids.set(original.uuid,copy.uuid);
    for(let i=0;i<original.children.length;i++)collect(original.children[i],copy.children[i]);
  }
  collect(model,object);
  for(const [original,copy] of objects)if(original.isSkinnedMesh){
    const bones=original.skeleton.bones.map(bone=>objects.get(bone));
    const skeleton=new THREE.Skeleton(bones,original.skeleton.boneInverses);
    copy.bind(skeleton,original.bindMatrix);
    skeletons.push(skeleton);
  }
  const tracks=clip.tracks.map(track=>{
    const [target,prop]=track.name.split('.');
    return new track.constructor(ids.get(target)+'.'+prop,track.times,track.values);
  });
  const mixer=new THREE.AnimationMixer(object);
  mixer.clipAction(new THREE.AnimationClip(clip.name,clip.duration,tracks)).play();
  return {mixer,dispose(){
    mixer.stopAllAction();
    for(const skeleton of skeletons)skeleton.dispose();
  }};
}
