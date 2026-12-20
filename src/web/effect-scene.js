import * as THREE from './three.module.min.js';
import {release} from './viewport.js';

const {clamp,lerp,degToRad}=THREE.MathUtils;
const blends=[null,THREE.ZeroFactor,THREE.OneFactor,THREE.SrcColorFactor,THREE.OneMinusSrcColorFactor,
  THREE.SrcAlphaFactor,THREE.OneMinusSrcAlphaFactor,THREE.DstAlphaFactor,THREE.OneMinusDstAlphaFactor,
  THREE.DstColorFactor,THREE.OneMinusDstColorFactor,THREE.SrcAlphaSaturateFactor];

function setBlend(material,layer){
  material.transparent=true;
  material.depthWrite=Boolean(layer.depth);
  material.blending=THREE.CustomBlending;
  material.blendEquation=THREE.AddEquation;
  material.blendSrc=blends[layer.blend[0]]??THREE.SrcAlphaFactor;
  material.blendDst=layer.blend[1]===11?THREE.OneMinusSrcAlphaFactor:
    blends[layer.blend[1]]??THREE.OneMinusSrcAlphaFactor;
}

function curve(layer,name,time,channel,base,noise=0){
  const keys=layer.curves?.[name];
  if(!keys?.length)return base;
  let fromTime=0,toTime=1,from=base,to=base;
  const scale=name==='color'?1/255:1;
  for(const key of keys){
    const moment=clamp(key.time+(key.spread??0)*noise,0,1);
    const value=(key.value[channel]+key.bias[channel]*noise)*scale;
    if(moment<=time&&moment>=fromTime){fromTime=moment;from=value;}
    if(moment>=time&&moment<=toTime){toTime=moment;to=value;}
  }
  return toTime===fromTime?from:lerp(from,to,(time-fromTime)/(toTime-fromTime));
}

function seedRandom(seed){
  let state=seed>>>0;
  return ()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296)*2-1;
}

function initializeLayer(group,layer){
  group.position.fromArray(layer.position);
  if(layer.ground)group.position.y=layer.groundY;
  group.rotation.set(...layer.rotation.map(degToRad),'YXZ');
}

function motionUpdate(group,layer,time){
  initializeLayer(group,layer);
  const track=layer.track,points=track?.points;
  if(!points?.length)return;
  const limit=points.at(-1).time;
  const local=track.loop&&limit>0?THREE.MathUtils.euclideanModulo(time,limit):clamp(time,0,limit);
  let low=0,high=points.length-1;
  while(high-low>1){
    const middle=(low+high)>>1;
    if(points[middle].time<=local)low=middle;
    else high=middle;
  }
  const a=points[low],b=points[high];
  const progress=b.time>a.time?clamp((local-a.time)/(b.time-a.time),0,1):0;
  const orientation=new THREE.Quaternion().setFromEuler(new THREE.Euler(...track.rotation.map(degToRad),'YXZ'));
  const position=new THREE.Vector3().fromArray(a.position).lerp(new THREE.Vector3().fromArray(b.position),progress);
  group.position.add(position.applyQuaternion(orientation)).add(new THREE.Vector3().fromArray(track.offset));
  if(track.turn)group.quaternion.multiply(orientation).multiply(
    new THREE.Quaternion().fromArray(a.rotation).slerp(new THREE.Quaternion().fromArray(b.rotation),progress));
}

function trailRibbon(layer,texture){
  const {trail,track}=layer;
  const end=track?.points?.at(-1)?.time??0;
  if(!(end>0&&trail.life>0&&trail.length>0&&trail.width>0))return null;
  const interval=clamp(trail.gap/Math.max(1,trail.splines),1/120,1/24);
  const samples=Math.min(4096,Math.ceil(end/interval));
  const offset=new THREE.Vector3().fromArray(trail.offset);
  const pose=new THREE.Object3D();
  const path=Array.from({length:samples+1},(_,i)=>{
    motionUpdate(pose,layer,i*end/samples);
    return offset.clone().applyQuaternion(pose.quaternion).add(pose.position);
  });
  const capacity=clamp(trail.edges*Math.max(1,trail.splines),2,192);
  const history=Array.from({length:capacity},()=>new THREE.Vector3());
  const ages=new Float32Array(capacity),distances=new Float32Array(capacity);
  const geometry=new THREE.BufferGeometry();
  const position=new THREE.BufferAttribute(new Float32Array(capacity*6),3).setUsage(THREE.DynamicDrawUsage);
  const tangent=new THREE.BufferAttribute(new Float32Array(capacity*6),3).setUsage(THREE.DynamicDrawUsage);
  const uv=new THREE.BufferAttribute(new Float32Array(capacity*4),2).setUsage(THREE.DynamicDrawUsage);
  const age=new THREE.BufferAttribute(new Float32Array(capacity*2),1).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position',position);
  geometry.setAttribute('tangentDirection',tangent);
  geometry.setAttribute('uv',uv);
  geometry.setAttribute('age',age);
  const indices=[];
  for(let i=0;i<capacity-1;i++){
    const v=i*2;
    indices.push(v,v+1,v+2,v+2,v+1,v+3);
  }
  geometry.setIndex(indices);
  const startColor=trail.startColor.slice(),endColor=trail.endColor.slice();
  const material=new THREE.ShaderMaterial({
    side:THREE.DoubleSide,
    uniforms:{sheet:{value:texture},topDown:{value:Boolean(texture?.userData.compressedDDS)},width:{value:trail.width},
      hasSheet:{value:Boolean(texture)},startColor:{value:new THREE.Vector4(...startColor)},endColor:{value:new THREE.Vector4(...endColor)}},
    vertexShader:`
      attribute vec3 tangentDirection;
      attribute float age;
      uniform float width;
      uniform bool topDown;
      varying vec2 vUV;
      varying float vAge;
      void main(){
        vec4 center=modelViewMatrix*vec4(position,1.);
        vec3 direction=mat3(modelViewMatrix)*tangentDirection;
        vec3 across=cross(direction,normalize(-center.xyz));
        float size=length(across);
        if(size>.000001)center.xyz+=across/size*((uv.y-.5)*width*length(modelViewMatrix[0].xyz));
        gl_Position=projectionMatrix*center;
        vUV=vec2(uv.x,topDown?uv.y:1.-uv.y);
        vAge=age;
      }`,
    fragmentShader:`
      uniform sampler2D sheet;
      uniform bool hasSheet;
      uniform vec4 startColor;
      uniform vec4 endColor;
      varying vec2 vUV;
      varying float vAge;
      void main(){
        vec4 color=mix(startColor,endColor,vAge);
        color.rgb=pow(clamp(color.rgb,0.,1.),vec3(2.2));
        gl_FragColor=(hasSheet?texture2D(sheet,vUV):vec4(1.))*color;
        #include <colorspace_fragment>
      }`
  });
  setBlend(material,{blend:trail.blend});
  material.userData.layerTextures=texture?[texture]:[];
  const mesh=new THREE.Mesh(geometry,material);
  mesh.name=layer.name+' · Trail';
  mesh.frustumCulled=false;
  const bounds=new THREE.Box3().setFromPoints(path).expandByScalar(trail.width*.5);
  const direction=new THREE.Vector3();
  function update(time){
    let count=0,length=0;
    for(let i=0;i<capacity;i++){
      const delay=i*interval,when=time-delay;
      if(delay>trail.life||(!track.loop&&when<0))break;
      const local=track.loop?THREE.MathUtils.euclideanModulo(when,end):Math.min(when,end);
      const at=local/end*samples,first=Math.min(samples-1,Math.floor(at));
      const point=history[count].lerpVectors(path[first],path[first+1],at-first);
      const previous=count?history[count-1]:null;
      const distance=previous?point.distanceTo(previous):0;
      if(count&&distance<.00001)continue;
      const remaining=trail.length-length;
      if(distance>remaining)point.lerp(previous,1-remaining/distance);
      length+=Math.min(distance,remaining);
      distances[count]=length;
      ages[count++]=delay/trail.life;
      if(length>=trail.length)break;
    }
    for(let i=0;i<count;i++){
      const point=history[i];
      direction.subVectors(history[Math.max(0,i-1)],history[Math.min(count-1,i+1)]);
      for(let edge=0;edge<2;edge++){
        const index=i*2+edge;
        position.setXYZ(index,point.x,point.y,point.z);
        tangent.setXYZ(index,direction.x,direction.y,direction.z);
        uv.setXY(index,1-distances[i]/(length||1),edge);
        age.setX(index,ages[i]);
      }
    }
    geometry.setDrawRange(0,Math.max(0,count-1)*6);
    for(const attribute of [position,tangent,uv,age])attribute.needsUpdate=true;
  }
  return {mesh,bounds,update};
}

function particleOrigin(emitter,noise){
  const point=emitter.origin.map((value,i)=>value+noise[i]*emitter.volume[i]*.5);
  const direction=emitter.direction.map((value,i)=>value+noise[i+3]*emitter.directionBias[i]);
  if(emitter.shape===0x10000&&emitter.positions?.length){
    const index=Math.min(emitter.positions.length-1,Math.floor((noise[6]+1)*.5*emitter.positions.length));
    for(let i=0;i<3;i++){
      point[i]+=emitter.positions[index][i];
      if(emitter.radialSpeed)direction[i]=emitter.directions[index][i];
    }
  }else if(emitter.shape===0x20000||emitter.shape===0x30000){
    const angle=Math.PI*(1+noise[6]),sphere=emitter.shape===0x30000;
    const elevation=sphere?noise[7]:0;
    const radial=Math.sqrt(Math.max(0,1-elevation*elevation));
    const radius=Math.max(0,emitter.radius+noise[8]*emitter.radiusBias);
    const x=Math.cos(angle)*radial,z=Math.sin(angle)*radial;
    point[0]+=x*radius;
    point[1]+=sphere?elevation*radius:noise[7]*(emitter.height??0)*.5;
    point[2]+=z*radius;
    if(emitter.radialSpeed){
      const theta=angle+(emitter.directionTurn??0);
      direction[0]=Math.cos(theta)*radial;
      direction[1]=elevation;
      direction[2]=Math.sin(theta)*radial;
    }
  }
  const speed=emitter.speed+noise[9]*emitter.speedBias;
  const magnitude=Math.hypot(...direction)||1;
  return {point,velocity:direction.map(v=>v*speed/magnitude)};
}

const trajectory=(particle,force,age,i)=>particle.point[i]+particle.velocity[i]*age+.5*force[i]*age*age;

function generateParticles(layer,end,limit){
  const emitter=layer.emitter,random=seedRandom(emitter.seed||1357);
  const births=[];
  const oneBurst=emitter.gap<=.00001&&emitter.gapBias<=.00001;
  for(let time=0;time<=end&&births.length<limit;){
    const batch=Math.min(limit-births.length,Math.max(0,Math.round(emitter.count+random()*emitter.countBias)));
    for(let i=0;i<batch;i++){
      const noise=Array.from({length:11},random);
      const age=Math.max(.016,emitter.age+emitter.ageBias*noise[10]);
      const duration=oneBurst&&emitter.age<=0?end:age;
      births.push({...particleOrigin(emitter,noise),time,duration,noise:noise[10]});
    }
    if(oneBurst)break;
    time+=Math.max(1/120,emitter.gap+random()*emitter.gapBias);
  }
  return births;
}

function textureAt(textures,time,loop){
  if(textures.length===1)return textures[0].map;
  let duration=0;
  for(const row of textures)duration+=Math.max(.001,row.time);
  let elapsed=loop&&duration>0?time%duration:time;
  for(const row of textures){
    elapsed-=Math.max(.001,row.time);
    if(elapsed<0)return row.map;
  }
  return textures.at(-1)?.map??null;
}

function particleMaterial(layer,textures){
  const material=new THREE.ShaderMaterial({
    uniforms:{sheet:{value:null},hasSheet:{value:false},topDown:{value:false},fixedOrientation:{value:Boolean(layer.flags&0x40)}},
    vertexShader:`
      attribute vec3 center;
      attribute vec3 shape;
      attribute vec4 tint;
      attribute vec4 region;
      uniform bool topDown;
      uniform bool fixedOrientation;
      varying vec4 vTint;
      varying vec2 vTexCoord;
      void main(){
        float c=cos(shape.z),s=sin(shape.z);
        vec2 corner=mat2(c,s,-s,c)*(position.xy*shape.xy);
        vec4 point=modelViewMatrix*vec4(center,1.);
        if(fixedOrientation)point=modelViewMatrix*vec4(center+vec3(corner,0.),1.);
        else point.xy+=corner;
        gl_Position=projectionMatrix*point;
        vTexCoord=mix(region.xy,region.zw,vec2(uv.x,1.-uv.y));
        if(!topDown)vTexCoord.y=1.-vTexCoord.y;
        vTint=vec4(pow(clamp(tint.rgb,0.,1.),vec3(2.2)),clamp(tint.a,0.,1.));
      }`,
    fragmentShader:`
      uniform sampler2D sheet;
      uniform bool hasSheet;
      varying vec4 vTint;
      varying vec2 vTexCoord;
      void main(){
        vec4 texel=hasSheet?texture2D(sheet,vTexCoord):vec4(1.);
        gl_FragColor=texel*vTint;
        #include <colorspace_fragment>
      }`
  });
  setBlend(material,layer);
  material.userData.layerTextures=textures.map(entry=>entry.map).filter(Boolean);
  return material;
}

function particles(layer,group,textures,duration){
  const lifespan=layer.loop?Math.max(.25,duration-layer.start):Math.max(.02,layer.lifetime);
  const amount=Math.max(1,Math.min(layer.emitter.maximum||512,1000));
  const births=generateParticles(layer,lifespan,16000);
  const force=layer.emitter.force;
  const geometry=new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1,1));
  const scene=new THREE.Mesh(geometry,particleMaterial(layer,textures));
  scene.frustumCulled=false;
  scene.userData.effectLayer=layer.name;
  group.add(scene);
  const attributes=[
    ['center',3],['shape',3],['tint',4],['region',4]
  ].map(([name,width])=>{
    const a=new THREE.InstancedBufferAttribute(new Float32Array(amount*width),width).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(name,a);
    return a;
  });
  const [center,shape,tint,region]=attributes;
  const bounds=new THREE.Box3(),previewBounds=new THREE.Box3();
  const v=new THREE.Vector3();
  const width=Math.max(.1,...layer.size.slice(0,2).map(Math.abs),
    ...(layer.curves?.size??[]).flatMap(k=>k.value.slice(0,2).map(Math.abs)));
  const rotation=new THREE.Quaternion().setFromEuler(new THREE.Euler(...layer.rotation.map(degToRad),'YXZ'));
  for(const p of births){
    for(const fraction of [0,.5,1]){
      const age=p.duration*fraction;
      v.set(trajectory(p,force,age,0),trajectory(p,force,age,1),trajectory(p,force,age,2));
      bounds.expandByPoint(v.applyQuaternion(rotation).add(group.position));
    }
    const age=Math.min(.08,p.duration*.5);
    v.set(trajectory(p,force,age,0),trajectory(p,force,age,1),trajectory(p,force,age,2));
    previewBounds.expandByPoint(v.applyQuaternion(rotation).add(group.position));
  }
  if(bounds.isEmpty())bounds.setFromCenterAndSize(group.position,new THREE.Vector3(1,1,1));
  bounds.expandByScalar(width*.65);
  if(previewBounds.isEmpty())previewBounds.copy(bounds);
  else previewBounds.expandByScalar(width*.65).expandByPoint(group.position);
  const baseUv=layer.uv[0]===layer.uv[2]||layer.uv[1]===layer.uv[3]?[0,0,1,1]:layer.uv;
  function update(time){
    let high=births.length,low=0;
    while(low<high){
      const middle=(low+high)>>1;
      if(births[middle].time<=time)low=middle+1;
      else high=middle;
    }
    let count=0;
    const oldest=Math.max(.06,layer.emitter.age+Math.abs(layer.emitter.ageBias),births[0]?.duration??0);
    for(let i=low-1;i>=0&&count<amount;i--){
      const p=births[i],age=time-p.time;
      if(age>oldest)break;
      if(age>=p.duration)continue;
      const t=age/p.duration,noise=p.noise;
      center.setXYZ(count,trajectory(p,force,age,0),trajectory(p,force,age,1),trajectory(p,force,age,2));
      const w=Math.max(.001,curve(layer,'size',t,0,layer.size[0],noise));
      const h=Math.max(.001,curve(layer,'size',t,1,layer.size[1],noise));
      shape.setXYZ(count,w,h,curve(layer,'rotation',t,0,age*layer.spin,noise));
      tint.setXYZW(count,curve(layer,'color',t,0,layer.tint[0],noise),curve(layer,'color',t,1,layer.tint[1],noise),
        curve(layer,'color',t,2,layer.tint[2],noise),curve(layer,'color',t,3,layer.tint[3],noise));
      region.setXYZW(count,curve(layer,'uv0',t,0,baseUv[0],noise),curve(layer,'uv0',t,1,baseUv[1],noise),
        curve(layer,'uv1',t,0,baseUv[2],noise),curve(layer,'uv1',t,1,baseUv[3],noise));
      count++;
    }
    geometry.instanceCount=count;
    for(const a of attributes)a.needsUpdate=true;
    const map=textureAt(textures,time,layer.textureLoop);
    const uniforms=scene.material.uniforms;
    uniforms.sheet.value=map;
    uniforms.hasSheet.value=Boolean(map);
    uniforms.topDown.value=Boolean(map?.userData.compressedDDS);
  }
  return {bounds,previewBounds,update};
}

function texturedPlane(layer,group,textures){
  const decal=layer.kind===6;
  const geometry=new THREE.PlaneGeometry(1,1);
  if(decal)geometry.rotateX(-Math.PI/2);
  else geometry.translate(0,.5,0);
  const texture=textureAt(textures,0,false);
  const map=decal&&texture?texture.clone():texture;
  if(decal&&map)map.userData.sharedImage=true;
  const material=new THREE.MeshBasicMaterial({map,side:THREE.DoubleSide});
  setBlend(material,layer);
  material.userData.layerTextures=textures.map(entry=>entry.map).filter(Boolean);
  const mesh=new THREE.Mesh(geometry,material);
  group.add(mesh);
  const width=Math.max(.01,Math.abs(layer.size[0]));
  const length=Math.max(.01,Math.abs(layer.size[2]||layer.size[1]||layer.speed));
  const bounds=new THREE.Box3().setFromCenterAndSize(group.position.clone(),new THREE.Vector3(width*2,length*2,length*2));
  function update(time,phase){
    const tint=layer.tint.map((value,i)=>curve(layer,'color',phase,i,value));
    material.color.setRGB(tint[0],tint[1],tint[2],THREE.SRGBColorSpace);
    material.opacity=clamp(tint[3],0,1);
    const w=curve(layer,'size',phase,0,width);
    const h=curve(layer,'size',phase,2,length);
    mesh.scale.set(w,decal?1:Math.min(Math.max(.01,layer.speed*time),h),h);
    if(decal){
      mesh.rotation.y=curve(layer,'rotation',phase,0,0);
      if(map){
        let distance=layer.speed*time;
        if(layer.scrollLimit>0)distance=layer.scrollLimit-Math.abs(distance%(2*layer.scrollLimit)-layer.scrollLimit);
        map.offset.x=texture.offset.x+distance*layer.scroll[0];
        map.offset.y=texture.offset.y-distance*layer.scroll[2];
      }
    }else material.map=textureAt(textures,time,layer.textureLoop);
  }
  return {bounds,update};
}

function meshLayer(layer,group,{model,clip,uv},textures){
  group.add(model);
  const materials=new Map();
  model.traverse(object=>{
    if(object.isMesh)for(const m of [object.material].flat()){
      if(materials.has(m))continue;
      materials.set(m,{color:m.color.clone(),opacity:m.opacity,map:m.map});
      if(m.map)m.userData.layerTextures=[...(m.userData.layerTextures??[]),m.map];
      m.userData.layerTextures=[...(m.userData.layerTextures??[]),...textures.map(t=>t.map).filter(Boolean)];
      setBlend(m,layer);
    }
  });
  const mixer=clip?new THREE.AnimationMixer(model):null;
  if(mixer)mixer.clipAction(clip).play();
  const tint=new THREE.Color();
  function update(time,phase){
    mixer?.setTime(time);
    uv?.update(time,true);
    model.scale.set(...layer.size.map((value,i)=>curve(layer,'size',phase,i,value)));
    model.rotation.set(...layer.turn.map((value,i)=>degToRad(curve(layer,'rotation',phase,i,value))),'YXZ');
    const rgba=layer.tint.map((value,i)=>curve(layer,'color',phase,i,value));
    tint.setRGB(rgba[0],rgba[1],rgba[2],THREE.SRGBColorSpace);
    const texture=textureAt(textures,time,layer.textureLoop);
    for(const [m,source] of materials){
      m.color.copy(source.color).multiply(tint);
      m.opacity=source.opacity*clamp(rgba[3],0,1);
      const next=texture??source.map;
      if(m.map!==next){
        if(!m.map!==!next)m.needsUpdate=true;
        m.map=next;
      }
    }
  }
  update(0,0);
  const bounds=new THREE.Box3().setFromObject(group);
  return {bounds,update};
}

function effectDuration(layers){
  let duration=.5;
  for(const layer of layers){
    const e=layer.emitter;
    const tail=e?e.age+Math.abs(e.ageBias):layer.line?.age??0;
    const trackDuration=layer.track?.points?.at(-1)?.time??0;
    duration=Math.max(duration,Math.max(0,layer.start)+Math.max(layer.loop?4:0,layer.lifetime,trackDuration)+tail+(layer.fade??0));
  }
  return Math.min(24,duration);
}

function lineLayer(layer,group,textures,duration){
  const line=layer.line;
  const capacity=Math.min(512,line.maximum),count=Math.min(capacity,line.count);
  const positions=new Float32Array(capacity*18),uvs=new Float32Array(capacity*12);
  const colors=new Float32Array(capacity*24);
  for(let i=0;i<capacity;i++)uvs.set([0,0,1,0,1,1,0,0,1,1,0,1],i*12);
  const geometry=new THREE.BufferGeometry();
  const position=new THREE.BufferAttribute(positions,3).setUsage(THREE.DynamicDrawUsage);
  const color=new THREE.BufferAttribute(colors,4).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position',position);
  geometry.setAttribute('uv',new THREE.BufferAttribute(uvs,2));
  geometry.setAttribute('color',color);
  const material=new THREE.MeshBasicMaterial({side:THREE.DoubleSide,vertexColors:true,map:textureAt(textures,0,false)});
  setBlend(material,layer);
  material.depthTest=line.depth;
  material.userData.layerTextures=textures.map(entry=>entry.map);
  const mesh=new THREE.Mesh(geometry,material);
  mesh.frustumCulled=false;
  group.add(mesh);
  const extent=Math.max(.1,Math.abs(line.radius)*Math.max(1,...(line.sphere??[]).map(Math.abs))+
    Math.abs(line.bias)+Math.abs(line.velocity)*line.age+Math.abs(line.width)+Math.abs(line.shake));
  const bounds=new THREE.Box3().setFromCenterAndSize(group.position,new THREE.Vector3().setScalar(extent*2));
  const origin=new THREE.Vector3(),radial=new THREE.Vector3(),direction=new THREE.Vector3(),side=new THREE.Vector3();
  const start=new THREE.Vector3(),end=new THREE.Vector3(),point=new THREE.Vector3();
  const tint=new THREE.Color();
  let opacity=1;
  const gap=Math.max(1/120,line.gap),emitUntil=layer.loop?duration-layer.start:layer.lifetime;
  let written=0;
  function write(center,sign){
    point.copy(center).addScaledVector(side,sign).toArray(positions,written*3);
    tint.toArray(colors,written*4);
    colors[written*4+3]=opacity;
    written++;
  }
  function update(time){
    const newest=Math.floor(Math.min(time,emitUntil)/gap);
    const oldest=Math.max(0,Math.floor((time-line.age)/gap)+1);
    written=0;
    for(let cycle=newest;cycle>=oldest&&written<capacity*6;cycle--){
      const age=Math.max(0,time-cycle*gap),fraction=clamp(age/line.age,0,1);
      const random=seedRandom((cycle+1)*1597334677+layer.name.length*1103515245);
      const width=curve(layer,'size',fraction,0,line.width);
      const length=curve(layer,'size',fraction,1,line.length);
      for(let index=0;index<count&&written<capacity*6;index++){
        const angle=(random()+1)*Math.PI,elevation=line.sphere?random():0;
        const tintNoise=random();
        tint.setRGB(curve(layer,'color',fraction,0,1,tintNoise),curve(layer,'color',fraction,1,1,tintNoise),
          curve(layer,'color',fraction,2,1,tintNoise),THREE.SRGBColorSpace);
        opacity=clamp(curve(layer,'color',fraction,3,1,tintNoise),0,1);
        const r=Math.sqrt(1-elevation*elevation);
        radial.set(r*Math.cos(angle),r*Math.sin(angle),elevation);
        if(line.sphere)direction.copy(radial);
        else direction.set(radial.x*line.targetRadius,radial.y*line.targetRadius,-1).normalize();
        origin.copy(radial).multiplyScalar(line.radius);
        if(line.sphere)origin.multiply(point.fromArray(line.sphere));
        origin.addScaledVector(direction,line.bias*random());
        const travelled=age*line.velocity;
        const tail=line.move?Math.sign(travelled)*Math.max(0,Math.abs(travelled)-Math.abs(length)):0;
        start.copy(origin).addScaledVector(direction,tail);
        end.copy(origin).addScaledVector(direction,travelled);
        side.crossVectors(direction,line.billboard?point.set(0,0,1):radial);
        if(side.lengthSq()<1e-8)side.crossVectors(direction,point.set(0,1,0));
        if(side.lengthSq()<1e-8)side.set(1,0,0);
        side.normalize();
        end.addScaledVector(side,line.shake*Math.sin(age*39+index));
        side.multiplyScalar(width*.5);
        write(start,1);write(end,1);write(end,-1);
        write(start,1);write(end,-1);write(start,-1);
      }
    }
    material.map=textureAt(textures,time,layer.textureLoop);
    geometry.setDrawRange(0,written);
    position.needsUpdate=color.needsUpdate=true;
  }
  return {bounds,update};
}

function postLayer(layer,group,textures){
  const {fullScreen,vertices,radius,loops}=layer.post;
  const uniforms={
    scale:{value:new THREE.Vector2(1,1)},center:{value:new THREE.Vector2()},
    tint:{value:new THREE.Color()},opacity:{value:0},sheet:{value:null},
    hasSheet:{value:false},topDown:{value:false}
  };
  const material=new THREE.ShaderMaterial({uniforms,
    vertexShader:`
      uniform vec2 scale;
      uniform vec2 center;
      varying vec2 texCoord;
      void main(){
        texCoord=uv;
        gl_Position=vec4(position.xy*scale+center,0.,1.);
      }`,
    fragmentShader:`
      uniform vec3 tint;
      uniform float opacity;
      uniform sampler2D sheet;
      uniform bool hasSheet;
      uniform bool topDown;
      varying vec2 texCoord;
      void main(){
        vec2 st=vec2(texCoord.x,topDown?1.-texCoord.y:texCoord.y);
        vec4 texel=hasSheet?texture2D(sheet,st):vec4(1.);
        gl_FragColor=vec4(tint,opacity)*texel;
        #include <colorspace_fragment>
      }`
  });
  setBlend(material,layer);
  material.depthTest=material.depthWrite=false;
  material.userData.layerTextures=textures.map(entry=>entry.map);
  const geometry=fullScreen?new THREE.PlaneGeometry(2,2):new THREE.CircleGeometry(1,clamp(vertices,6,128));
  const mesh=new THREE.Mesh(geometry,material);
  mesh.frustumCulled=false;
  mesh.renderOrder=10_000;
  const viewport=new THREE.Vector2(),projected=new THREE.Vector3();
  mesh.onBeforeRender=(renderer,_scene,camera)=>{
    if(fullScreen)return;
    renderer.getSize(viewport);
    if(viewport.x<=0||viewport.y<=0)return;
    const pixels=Math.max(.5,Math.abs(radius));
    uniforms.scale.value.set(2*pixels/viewport.x,2*pixels/viewport.y);
    group.getWorldPosition(projected).project(camera);
    uniforms.center.value.set(projected.x,projected.y);
  };
  group.add(mesh);
  function update(time,phase){
    const subPhase=phase*clamp(loops,1,1000)%1;
    uniforms.opacity.value=1-Math.abs(2*subPhase-1);
    uniforms.tint.value.setRGB(curve(layer,'color',phase,0,1),curve(layer,'color',phase,1,1),
      curve(layer,'color',phase,2,1),THREE.SRGBColorSpace);
    const texture=textureAt(textures,time,layer.textureLoop);
    uniforms.sheet.value=texture;
    uniforms.hasSheet.value=Boolean(texture);
    uniforms.topDown.value=Boolean(texture?.userData.compressedDDS);
  }
  return {bounds:new THREE.Box3(),update};
}

function lightningLayer(layer,group,textures){
  const {amplitude,roughness,interval}=layer.lightning;
  const height=Math.max(2,Math.abs(amplitude)*2,Math.max(...layer.size.map(Math.abs))*8);
  const segments=32,positions=new Float32Array((segments+1)*12);
  const uv=[],indices=[];
  for(let i=0;i<=segments;i++){
    uv.push(0,i/segments,1,i/segments,0,i/segments,1,i/segments);
    if(i<segments)for(let ribbon=0;ribbon<2;ribbon++){
      const vertex=i*4+ribbon*2;
      indices.push(vertex,vertex+1,vertex+4,vertex+1,vertex+5,vertex+4);
    }
  }
  const geometry=new THREE.BufferGeometry();
  const position=new THREE.BufferAttribute(positions,3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position',position);
  geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geometry.setIndex(indices);
  const material=new THREE.MeshBasicMaterial({side:THREE.DoubleSide,map:textureAt(textures,0,false)});
  setBlend(material,layer);
  material.userData.layerTextures=textures.map(entry=>entry.map);
  const mesh=new THREE.Mesh(geometry,material);
  mesh.frustumCulled=false;
  group.add(mesh);
  const bounds=new THREE.Box3().setFromCenterAndSize(group.position,new THREE.Vector3(height,height,height));
  const points=Array.from({length:segments+1},()=>new THREE.Vector3());
  const cadence=Math.max(1/120,interval||.05);
  let step=-1;
  function update(time,phase){
    const tick=Math.floor(time/cadence);
    if(tick!==step){
      step=tick;
      const random=seedRandom((tick+1)*1597334677+layer.name.length*1103515245);
      const falloff=clamp(Math.abs(roughness),0,1);
      points[0].set(0,height*.5,0);
      points[segments].set(0,-height*.5,0);
      for(let span=segments,distance=Math.abs(amplitude);span>1;span/=2,distance*=falloff){
        for(let index=0;index<segments;index+=span){
          const middle=points[index+span/2].copy(points[index]).lerp(points[index+span],.5);
          middle.x+=random()*distance;
          middle.z+=random()*distance;
        }
      }
    }
    const tint=layer.tint.map((value,i)=>curve(layer,'color',phase,i,value));
    material.color.setRGB(tint[0],tint[1],tint[2],THREE.SRGBColorSpace);
    material.opacity=clamp(tint[3],0,1);
    const widths=layer.size.map((value,i)=>curve(layer,'size',phase,i,value));
    for(let i=0;i<points.length;i++){
      const progress=i/segments;
      const width=progress<.5?lerp(widths[0],widths[2],progress*2):lerp(widths[2],widths[1],progress*2-1);
      const halfWidth=Math.max(.005,Math.abs(width)*.5);
      const p=points[i];
      position.setXYZ(i*4,p.x-halfWidth,p.y,p.z);
      position.setXYZ(i*4+1,p.x+halfWidth,p.y,p.z);
      position.setXYZ(i*4+2,p.x,p.y,p.z-halfWidth);
      position.setXYZ(i*4+3,p.x,p.y,p.z+halfWidth);
    }
    position.needsUpdate=true;
    material.map=textureAt(textures,time,layer.textureLoop);
  }
  return {bounds,update};
}

export async function makeEffectScene(layers,{loadTexture,loadModel,signal,screenEffects=false}){
  const scene=new THREE.Group(),bounds=new THREE.Box3(),previewBounds=new THREE.Box3(),active=[];
  const duration=effectDuration(layers);
  const texturePromises=new Map(),textureSet=new Set(),used=new Set();
  let unsupported=0,partial=0,missing=0;
  const textureFor=name=>{
    const key=name.toLowerCase();
    if(!texturePromises.has(key))texturePromises.set(key,loadTexture(name).then(texture=>{
      if(texture)textureSet.add(texture);
      return texture;
    }).catch(()=>null));
    return texturePromises.get(key);
  };
  try{
    for(const layer of layers){
      signal.throwIfAborted();
      if(layer.sub){
        partial++;
        continue;
      }
      const line=layer.line;
      const drawableLine=layer.kind===9&&line?.age>0&&line.count>0&&line.maximum>0;
      const drawablePost=layer.kind===7&&layer.post&&screenEffects;
      const drawableLightning=layer.kind===5&&layer.lightning;
      if(!drawableLine&&!drawablePost&&!drawableLightning&&![1,2,3,6].includes(layer.kind)){unsupported++;continue;}
      const sequence=layer.textures?.length?layer.textures:layer.texture?[{name:layer.texture,time:1}]:[];
      const [loaded,trailTexture]=await Promise.all([
        Promise.all(sequence.map(async row=>({...row,map:row.name?await textureFor(row.name):null}))),
        layer.trail?.texture?textureFor(layer.trail.texture):null
      ]);
      const textures=loaded.filter(row=>row.map);
      const missingTexture=sequence.length&&textures.length<sequence.length;
      const missingTrail=layer.trail?.texture&&!trailTexture;
      const trail=layer.trail&&!missingTrail?trailRibbon(layer,trailTexture):null;
      if(missingTexture||missingTrail)missing++;
      const canDraw=!missingTexture||textures.length||layer.kind===2||drawablePost;
      if(!canDraw&&!trail)continue;
      const group=new THREE.Group();
      initializeLayer(group,layer);
      let renderer;
      if(!canDraw)renderer={bounds:new THREE.Box3(),update(){}};
      else if(layer.kind===2){
        const model=await loadModel(layer);
        if(!model){
          if(!missingTexture&&!missingTrail)missing++;
          if(!trail)continue;
          renderer={bounds:new THREE.Box3(),update(){}};
        }else renderer=meshLayer(layer,group,model,textures);
      }else if(layer.kind===1)renderer=particles(layer,group,textures,duration);
      else if(drawableLine)renderer=lineLayer(layer,group,textures,duration);
      else if(drawablePost)renderer=postLayer(layer,group,textures);
      else if(drawableLightning)renderer=lightningLayer(layer,group,textures);
      else renderer=texturedPlane(layer,group,textures);
      if(layer.flags&(0x40|0x80|0x100|0x02000000|0x40000000)||layer.trail&&!trail||layer.kind===3||drawableLine||drawableLightning||drawablePost||
        layer.track&&!layer.track.points?.length)partial++;
      for(const row of textures)used.add(row.map);
      scene.add(group);
      if(trail){
        if(trailTexture)used.add(trailTexture);
        scene.add(trail.mesh);
        bounds.union(trail.bounds);
        previewBounds.union(trail.bounds);
      }
      active.push({group,renderer,layer,trail});
      if(!renderer.bounds.isEmpty()){
        bounds.union(renderer.bounds);
        previewBounds.union(renderer.previewBounds??renderer.bounds);
        for(const point of layer.track?.points??[]){
          bounds.expandByPoint(new THREE.Vector3().fromArray(point.position).add(group.position));
        }
      }
    }
    signal.throwIfAborted();
    if(bounds.isEmpty()||bounds.getSize(new THREE.Vector3()).lengthSq()<.001){
      bounds.setFromCenterAndSize(new THREE.Vector3(),new THREE.Vector3(1,1,1));
    }
    if(previewBounds.isEmpty()||previewBounds.getSize(new THREE.Vector3()).lengthSq()<.001)previewBounds.copy(bounds);
    function update(time){
      for(const {group,renderer,layer,trail} of active){
        const local=time-layer.start,life=Math.max(.001,layer.lifetime);
        const tail=layer.emitter?Math.max(0,layer.emitter.age+Math.abs(layer.emitter.ageBias)):layer.line?.age??0;
        group.visible=local>=0&&(layer.loop||local<life+tail+(layer.fade??0));
        if(trail){
          trail.mesh.visible=group.visible;
          if(group.visible)trail.update(local);
        }
        if(!group.visible)continue;
        motionUpdate(group,layer,local);
        const phase=layer.loop?local/life%1:clamp(local/life,0,1);
        renderer.update(local,phase);
      }
    }
    update(0);
    return {scene,bounds,previewBounds,duration,update,rendered:active.length,unsupported,partial,missing};
  }catch(error){
    release(scene);
    throw error;
  }finally{
    for(const texture of textureSet)if(!used.has(texture)){
      texture.image?.close?.();
      texture.dispose();
    }
  }
}
