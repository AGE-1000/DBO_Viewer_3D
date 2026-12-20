import * as THREE from './three.module.min.js';

const dictionaryType=43, animationType=27;
const linearType=0x1c0, parameterType=0x1c1;
const uvFlip=new THREE.Matrix3().set(1,0,0,0,-1,1,0,0,1);

function chunks(view,start,end){
  const sections=[];
  for(let offset=start;offset+12<=end;){
    const from=offset+12,to=from+view.getUint32(offset+4,true);
    if(to>end)throw new Error('Niekompletna sekcja animacji UVA.');
    sections.push({kind:view.getUint32(offset,true),from,to});
    offset=to;
  }
  return sections;
}

function readAnimation(view,{from,to}){
  const headerSize=88,frameSize=32;
  if(to-from<headerSize||view.getUint32(from,true)!==0x100)return null;
  const type=view.getUint32(from+4,true),count=view.getUint32(from+8,true);
  const duration=view.getFloat32(from+16,true);
  if(![linearType,parameterType].includes(type)||!count||count>100000||
    from+headerSize+count*frameSize>to||!Number.isFinite(duration)||duration<=0)return null;
  const name=new TextDecoder().decode(new Uint8Array(view.buffer,from+24,32)).split('\0',1)[0].toLowerCase();
  if(!name)return null;
  const tracks=[],owners=new Uint8Array(count);
  for(let index=0;index<count;index++){
    const offset=from+headerSize+index*frameSize;
    const time=view.getFloat32(offset,true);
    const previous=view.getInt32(offset+28,true);
    if(!Number.isFinite(time)||time<0||time>duration+.001)return null;
    const data=Array.from({length:6},(_,i)=>view.getFloat32(offset+4+i*4,true));
    if(!data.every(Number.isFinite))return null;
    if(time===0){
      if(tracks.length>=8||index!==tracks.length)return null;
      owners[index]=tracks.length;
      tracks.push({channel:view.getUint32(from+56+tracks.length*4,true),keys:[]});
    }else{
      if(previous<0||previous>=index||!tracks.length)return null;
      owners[index]=owners[previous];
    }
    const keys=tracks[owners[index]].keys;
    if(keys.length&&time<=keys.at(-1).time)return null;
    keys.push({time,data});
  }
  return {name,type,duration,tracks};
}

export function readUvDictionary(buffer){
  const view=new DataView(buffer);
  const dict=chunks(view,0,view.byteLength).find(section=>section.kind===dictionaryType);
  if(!dict)return new Map();
  const result=new Map();
  for(const entry of chunks(view,dict.from,dict.to)){
    if(entry.kind!==animationType)continue;
    const animation=readAnimation(view,entry);
    if(animation&&!result.has(animation.name))result.set(animation.name,animation);
  }
  return result;
}

function matrixAt(track,type,time,matrix){
  const keys=track.keys;
  let low=0,high=keys.length-1;
  while(high-low>1){
    const middle=(low+high)>>1;
    if(keys[middle].time<=time)low=middle;
    else high=middle;
  }
  const a=keys[low],b=keys[high];
  const fraction=a===b?0:THREE.MathUtils.clamp((time-a.time)/(b.time-a.time),0,1);
  const value=i=>THREE.MathUtils.lerp(a.data[i],b.data[i],fraction);
  if(type===linearType)return matrix.set(value(0),value(2),value(4),value(1),value(3),value(5),0,0,1);
  const turn=b.data[0]-a.data[0];
  const theta=a.data[0]+Math.atan2(Math.sin(turn),Math.cos(turn))*fraction;
  const c=Math.cos(theta),s=Math.sin(theta);
  const sx=value(1),sy=value(2),skew=value(3),x=value(4)-.5,y=value(5)-.5;
  return matrix.set(c*sx-s*skew,-s*sy,c*x-s*y+.5,s*sx+c*skew,c*sy,s*x+c*y+.5,0,0,1);
}

export function bindUvAnimations(object,animations,label,{map=false}={}){
  const materials=new Set();
  object.traverse(node=>{if(node.isMesh)for(const material of [node.material].flat())materials.add(material);});
  const singleWaterfall=map&&/water[_-]?fall/i.test(label)&&
    new Set([...materials].map(material=>material.userData.textureName).filter(Boolean)).size===1;
  const tutorial=map&&label.toLowerCase()==='d0_tutorial_001.dff';
  const targets=[];
  let duration=0;
  for(const material of materials){
    if(!material.map)continue;
    const layers=(material.userData.uvAnimations??[]).map(name=>animations.get(name.toLowerCase()))
      .filter(animation=>animation?.tracks.some(track=>track.channel===0));
    const textureName=material.userData.textureName??'';
    const waterfall=map&&(singleWaterfall||/water[_-]?fall/i.test(textureName)||
      (tutorial&&textureName.toLowerCase()==='tutorialmap_007'));
    if(!layers.length&&waterfall){
      layers.push(waterfallScroll);
    }
    if(!layers.length)continue;
    const original=material.map,texture=original.clone();
    if(original.matrixAutoUpdate)original.updateMatrix();
    const base=original.matrix.clone().multiply(uvFlip);
    texture.userData.sharedImage=true;
    texture.matrixAutoUpdate=false;
    material.userData.layerTextures=[...(material.userData.layerTextures??[]),original];
    material.map=texture;
    targets.push({texture,layers,base});
    for(const animation of layers)duration=Math.max(duration,animation.duration);
  }
  if(!targets.length)return null;
  const transform=new THREE.Matrix3(),sample=new THREE.Matrix3();
  function update(time,repeat){
    for(const target of targets){
      transform.identity();
      for(const animation of target.layers){
        const position=repeat&&time>animation.duration?time%animation.duration:Math.min(time,animation.duration);
        for(const track of animation.tracks)if(track.channel===0){
          transform.multiply(matrixAt(track,animation.type,position,sample));
        }
      }
      target.texture.matrix.copy(target.base).multiply(transform).multiply(uvFlip);
    }
  }
  update(0,false);
  return {name:label,duration,update};
}

const waterfallScroll={type:linearType,duration:1.75,tracks:[{channel:0,keys:[
  {time:0,data:[1,0,0,1,0,0]},{time:1.75,data:[1,0,0,1,0,-1]}
]}]};

export function findObjectUvFile(path,files) {
  const next=path.toLowerCase().replace(/\.dff$/,'.uva');
  const animation=next.replace(/^object\/mesh\//,'object/animation/');
  const firstVariant=animation.replace(/_\d{3}\.uva$/,'_001.uva');
  return files.get(animation)??files.get(next)??files.get(firstVariant);
}
