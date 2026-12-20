import * as THREE from './three.module.min.js';

function explorer() {
  const avatar=new THREE.Group();
  const coat=new THREE.MeshStandardMaterial({color:0xea8b31,roughness:.72});
  const dark=new THREE.MeshStandardMaterial({color:0x263645,roughness:.82});
  const accent=new THREE.MeshStandardMaterial({color:0x5dd8cb,roughness:.52});
  const face=new THREE.MeshStandardMaterial({color:0xce9b74,roughness:.8});
  const box=(parent,material,width,height,depth,x,y,z)=>{
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(width,height,depth),material);
    mesh.position.set(x,y,z);
    parent.add(mesh);
    return mesh;
  };
  const top=new THREE.Mesh(new THREE.SphereGeometry(.24,14,9),face);
  top.position.set(0,1.81,0);
  avatar.add(top);
  const helmet=new THREE.Mesh(new THREE.SphereGeometry(.26,14,7,0,Math.PI*2,0,Math.PI*.53),dark);
  helmet.position.copy(top.position);
  avatar.add(helmet);
  box(avatar,accent,.37,.11,.11,0,1.8,.18);
  box(avatar,coat,.62,.66,.37,0,1.21,0);
  box(avatar,dark,.55,.13,.41,0,.91,0);
  box(avatar,dark,.43,.48,.19,0,1.26,-.25);
  box(avatar,accent,.26,.055,.025,0,1.26,-.355);

  const legs=[],arms=[];
  for(const sign of [-1,1]){
    const leg=new THREE.Group();
    leg.position.set(sign*.16,.88,0);
    box(leg,dark,.235,.73,.265,0,-.365,0);
    box(leg,coat,.245,.17,.36,0,-.79,.047);
    legs.push(leg);
    avatar.add(leg);
    const arm=new THREE.Group();
    arm.position.set(sign*.4,1.49,0);
    box(arm,coat,.175,.44,.2,0,-.20,0);
    box(arm,dark,.175,.15,.2,0,-.48,0);
    arms.push(arm);
    avatar.add(arm);
  }
  return {avatar,legs,arms};
}

function normalizeAngle(radians){
  return Math.atan2(Math.sin(radians),Math.cos(radians));
}

const stepRise=distance=>.31+distance*.9;

export function measureWalkerModel(object) {
  // Only the body and a mounted vehicle determine the walker's height.
  object.updateMatrixWorld(true);
  const bounds=object.riderBounds
    ?object.riderBounds.clone().applyMatrix4(object.riderRoot.matrixWorld)
    :new THREE.Box3().setFromObject(object,true);
  if(object.equipment?.vehicle)bounds.expandByObject(object.equipment.vehicle.gear,true);
  const center=bounds.getCenter(new THREE.Vector3()),size=bounds.getSize(new THREE.Vector3());
  const extent=Math.max(size.x,size.y,size.z);
  if(bounds.isEmpty()||![...center,...size].every(Number.isFinite)||extent<.001){
    throw new Error('Model nie ma prawidłowych wymiarów.');
  }
  return {center,size,floor:bounds.min.y,extent};
}

export function createWalker(start,ground,yaw,trace) {
  const avatar=new THREE.Group();
  const guide=explorer();
  avatar.add(guide.avatar);
  avatar.position.copy(start);
  avatar.rotation.y=yaw;
  const direction=new THREE.Vector3(),look=new THREE.Vector3(),lastGround=start.clone();
  const segmentStart=new THREE.Vector3(),segmentEnd=new THREE.Vector3();
  let pitch=.31,distance=12,verticalSpeed=0,airborne=false,flying=false,phase=0,swing=0;
  let lastSpace=-Infinity,body=guide.avatar,height=2,cameraScale=1;
  let mixer=null,actions={},activeAction=null;
  let cameraDirty=true;

  function clearAnimations(){
    mixer?.stopAllAction();
    mixer=null;
    actions={};
    activeAction=null;
  }
  function setAnimations(clips){
    clearAnimations();
    const movement=clips.walk??clips.run;
    if(!clips.idle&&movement){
      const tracks=movement.tracks.map(track=>new track.constructor(track.name,[0],track.values.slice(0,track.getValueSize())));
      clips={...clips,idle:new THREE.AnimationClip('Spoczynek',1,tracks)};
    }
    mixer=new THREE.AnimationMixer(body);
    for(const [role,clip] of Object.entries(clips))actions[role]=mixer.clipAction(clip);
  }
  function setModel(object,fitSize=false){
    const previous=body;
    const next=object??guide.avatar;
    if(next===previous)return null;
    const dimensions=object?measureWalkerModel(object):null;
    avatar.remove(previous);
    body=next;
    if(dimensions){
      const {center,size,floor,extent}=dimensions;
      const scale=fitSize?THREE.MathUtils.clamp(extent,1.3,5)/extent:1;
      height=Math.max(.35,size.y*scale);
      object.scale.multiplyScalar(scale);
      object.position.sub(new THREE.Vector3(center.x,floor,center.z)).multiplyScalar(scale);
      cameraScale=THREE.MathUtils.clamp(Math.max(size.y,size.x*.8,size.z*.8)*scale/2,.65,20);
      if(previous===guide.avatar)guide.avatar.visible=false;
    }else{
      height=2;
      cameraScale=1;
      guide.avatar.visible=true;
    }
    avatar.add(body);
    clearAnimations();
    cameraDirty=true;
    return previous===guide.avatar?null:previous;
  }
  function toggleFlight(){
    flying=!flying;
    mixer?.stopAllAction();
    activeAction=null;
    lastSpace=-Infinity;
    airborne=!flying;
    verticalSpeed=0;
    if(flying)avatar.position.y+=Math.max(1.7,height*.7);
    else {
      const {x,z}=avatar.position;
      const sample=ground(x,z,avatar.position.y);
      if(!sample||sample.waterDepth>=1.4)avatar.position.copy(lastGround);
      else if(avatar.position.y<sample.height)avatar.position.y=sample.height;
    }
    cameraDirty=true;
    return flying;
  }
  function pressSpace(now){
    if(now-lastSpace<=330){
      toggleFlight();
      return true;
    }
    lastSpace=now;
    if(!flying&&!airborne&&ground(avatar.position.x,avatar.position.z,avatar.position.y)){
      airborne=true;
      verticalSpeed=7.8;
    }
    return false;
  }
  function clearInput(){lastSpace=-Infinity;}
  function turn(dx,dy){
    yaw-=dx*.006;
    pitch=THREE.MathUtils.clamp(pitch+dy*.004,.10,1.10);
    cameraDirty=true;
  }
  function zoom(delta){
    distance=THREE.MathUtils.clamp(distance*Math.exp(delta*.0015),4.5,26);
    cameraDirty=true;
  }
  function updateCamera(camera){
    const p=avatar.position;
    look.set(p.x,p.y+height*.68,p.z);
    const horizontal=distance*cameraScale*Math.cos(pitch);
    const x=look.x-Math.sin(yaw)*horizontal,z=look.z-Math.cos(yaw)*horizontal;
    const floor=flying?-Infinity:ground(x,z,look.y)?.height??-Infinity;
    camera.position.set(x,Math.max(floor+.6,look.y+Math.sin(pitch)*distance*cameraScale),z);
    const wall=flying?null:trace?.(look,camera.position);
    if(wall!=null){
      const distance=look.distanceTo(camera.position);
      camera.position.lerpVectors(look,camera.position,Math.max(.06,wall-.3)/distance);
    }
    camera.lookAt(look);
    cameraDirty=false;
  }
  function canStep(dx,dz,old){
    if(flying)return true;
    const p=avatar.position,step=Math.hypot(dx,dz),rise=stepRise(step);
    const base=airborne?p.y:old.height;
    const sample=ground(p.x+dx,p.z+dz,base,rise);
    if(!sample||sample.waterDepth>=1.4||sample.height-base>rise)return false;
    if(!trace)return true;
    const radius=THREE.MathUtils.clamp(height*.14,.16,.4);
    const sideX=dz*radius/step,sideZ=-dx*radius/step,reach=1+radius/step;
    for(const level of [Math.max(.4,height*.27),Math.max(.55,height*.65)]){
      for(const side of [0,.8,-.8]){
        const x=p.x+sideX*side,z=p.z+sideZ*side,y=p.y+level;
        segmentStart.set(x,y,z);
        segmentEnd.set(x+dx*reach,y,z+dz*reach);
        if(trace(segmentStart,segmentEnd,true)!=null)return false;
      }
    }
    return true;
  }
  function update(delta,keys,camera){
    const p=avatar.position;
    const before=flying?null:ground(p.x,p.z,p.y);
    const forward=Number(keys.has('KeyW'))-Number(keys.has('KeyS'));
    const strafe=Number(keys.has('KeyD'))-Number(keys.has('KeyA'));
    const running=keys.has('ShiftLeft')||keys.has('ShiftRight');
    const speed=flying?(running?160:60):(running?26:12);
    let moved=false;
    if((flying||before)&&(forward||strafe)&&delta>0){
      direction.set(Math.sin(yaw)*forward-Math.cos(yaw)*strafe,0,Math.cos(yaw)*forward+Math.sin(yaw)*strafe);
      direction.normalize();
      const distance=speed*delta;
      const dx=direction.x*distance,dz=direction.z*distance;
      if(canStep(dx,dz,before)){
        p.x+=dx;
        p.z+=dz;
        moved=true;
      }else if(dx&&canStep(dx,0,before)){
        p.x+=dx;
        moved=true;
      }else if(dz&&canStep(0,dz,before)){
        p.z+=dz;
        moved=true;
      }
      if(moved){
        const desired=Math.atan2(direction.x,direction.z);
        avatar.rotation.y+=normalizeAngle(desired-avatar.rotation.y)*Math.min(1,delta*15);
      }
    }
    if(flying){
      const vertical=Number(keys.has('Space')||keys.has('KeyE'))-Number(keys.has('KeyQ'));
      if(vertical&&delta>0)p.y+=vertical*speed*.6*delta;
      if(moved||vertical)cameraDirty=true;
    }else{
      const rise=!airborne&&moved ? stepRise(speed*delta) : undefined;
      const floor=ground(p.x,p.z,p.y,rise);
      if(floor&&floor.waterDepth<1.4)lastGround.set(p.x,floor.height,p.z);
      if(floor&&(moved||airborne)){
        if(!airborne&&p.y-floor.height>.9){
          airborne=true;
          verticalSpeed=0;
        }
        if(airborne){
          verticalSpeed-=23*delta;
          p.y+=verticalSpeed*delta;
          if(p.y<=floor.height){
            p.y=floor.height;
            airborne=false;
            verticalSpeed=0;
          }
        }else p.y=floor.height;
        cameraDirty=true;
      }
    }
    const previous=swing;
    if(moved&&!airborne&&!flying)phase+=delta*(running?16:10);
    swing=THREE.MathUtils.lerp(swing,moved&&!airborne&&!flying?(running?.65:.44):0,Math.min(1,delta*14));
    const animating=Math.abs(swing-previous)>.0005||moved;
    if(animating)for(let i=0;i<2;i++){
      const bend=Math.sin(phase+i*Math.PI)*swing;
      guide.legs[i].rotation.x=bend;
      guide.arms[i].rotation.x=-bend*.77;
    }
    const gait=running?(actions.run??actions.walk):(actions.walk??actions.run);
    const active=flying?(moved?(actions.fly??actions.hover):(actions.hover??actions.fly)):
      moved&&!airborne?gait:null;
    const next=active??actions.idle??null;
    if(next!==activeAction){
      next?.reset().play();
      if(activeAction&&next)activeAction.crossFadeTo(next,.15,false);
      else activeAction?.stop();
      activeAction=next;
    }
    if(activeAction){
      let pace=1;
      if(!flying&&active===gait){
        if(running&&!actions.run)pace=1.35;
        if(!running&&!actions.walk)pace=.78;
      }
      activeAction.setEffectiveTimeScale(pace);
      mixer.update(delta);
    }
    const aura=body.equipment?.aura?.animate;
    aura?.(delta);
    const changed=cameraDirty||animating||Boolean(activeAction)||Boolean(aura);
    if(cameraDirty)updateCamera(camera);
    return changed;
  }
  return {avatar,position:avatar.position,turn,zoom,update,setModel,pressSpace,clearInput,setAnimations,clearAnimations,
    isFlying:()=>flying,disposeExtras:()=>body===guide.avatar?null:guide.avatar};
}

export function sampleTerrainSector(sector,config,x,z){
  const u=(sector.x-x)/config.tileSize,v=(z-sector.z)/config.tileSize;
  const n=config.tiles;
  if(u<0||v<0||u>n||v>n)return null;
  const i=Math.min(n-1,Math.floor(u)),j=Math.min(n-1,Math.floor(v));
  const du=u-i,dv=v-j;
  const h=sector.heights;
  const at=j*(n+1)+i;
  const a=h[at],b=h[at+1],c=h[at+n+1],d=h[at+n+2];
  const height=du+dv<=1?a+(b-a)*du+(c-a)*dv:d+(c-d)*(1-du)+(b-d)*(1-dv);
  return {height,waterDepth:sector.water?Math.max(0,sector.water.height-height):0};
}
