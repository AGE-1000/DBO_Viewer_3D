import * as THREE from './three.module.min.js';
import {createAtmosphere} from './atmosphere.js';

export const sharedModel = Symbol('shared model');
export const resourceLeases = Symbol('resource leases');

export function disposeTexture(texture) {
  if(!texture?.isTexture)return;
  if(!texture.userData.sharedImage)texture.image?.close?.();
  texture.dispose();
}

export function release(subject) {
  const materials=new Set(),geometries=new Set(),textures=new Set(),skeletons=new Set(),leases=[];
  function collect(object){
    if(object[sharedModel]){
      leases.push(object[sharedModel]);
      return;
    }
    if(object.geometry)geometries.add(object.geometry);
    if(object.skeleton)skeletons.add(object.skeleton);
    for(const material of [object.material].flat())if(material&&!materials.has(material)){
      materials.add(material);
      for(const slot of ['map','normalMap','bumpMap','envMap','emissiveMap','aoMap','lightMap','metalnessMap','roughnessMap','alphaMap']){
        if(material[slot])textures.add(material[slot]);
      }
      if(material.faceLayer)textures.add(material.faceLayer);
      if(Array.isArray(material.userData.layerTextures)){
        for(const texture of material.userData.layerTextures)if(texture?.isTexture)textures.add(texture);
      }
      if(material[resourceLeases])leases.push(...material[resourceLeases]);
    }
    for(const child of object.children)collect(child);
  }
  collect(subject);
  for(const geometry of geometries)geometry.dispose();
  for(const skeleton of skeletons)skeleton.dispose();
  for(const material of materials)material.dispose();
  for(const texture of textures)disposeTexture(texture);
  for(const drop of leases)drop();
}

export function viewport(stage) {
  const renderer=new THREE.WebGLRenderer({antialias:true,alpha:true,powerPreference:'high-performance'});
  const gl=renderer.getContext();
  const debug=gl.getExtension('WEBGL_debug_renderer_info');
  const gpuName=debug?String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)):'Nazwa układu niedostępna';
  const software=/swiftshader|llvmpipe|softpipe|software raster|basic render driver/i.test(gpuName);
  const compressedDDS=renderer.extensions.has('WEBGL_compressed_texture_s3tc')&&
    renderer.extensions.has('WEBGL_compressed_texture_s3tc_srgb');
  renderer.setPixelRatio(Math.min(window.devicePixelRatio,1));
  let needsRender=true,walker=null;
  function invalidate(){needsRender=true;}
  renderer.setClearColor(0x000000,0);
  stage.prepend(renderer.domElement);
  const scene=new THREE.Scene();
  const hemisphere=new THREE.HemisphereLight(0xe6f2ff,0xa39a8b,2.1);
  scene.add(hemisphere);
  const sun=new THREE.DirectionalLight(0xffeccd,2);
  sun.position.set(6,10,5);
  scene.add(sun);
  const fill=new THREE.DirectionalLight(0xc3ddff,.8);
  fill.position.set(-5,3,-7);
  scene.add(fill);
  const atmosphere=createAtmosphere(scene,[hemisphere,sun,fill]);
  const grid=new THREE.GridHelper(10,20,0x596573,0x36434f);
  scene.add(grid);
  const camera=new THREE.PerspectiveCamera(42,1,.005,16000);
  const focus=new THREE.Vector3(0,1,0);
  let angle=.65,elevation=.34,radius=5,maxRadius=10000,subject=null,drag=null,mode='orbit',wire=false,cameraCallback=null;
  const keys=new Set();
  const clock=new THREE.Clock();
  let flyAngle=0,flyPitch=0;
  let cameraTick=0,flightCallback=null,animationCallback=null;

  function orbit() {
    invalidate();
    const flat=Math.cos(elevation)*radius;
    camera.position.set(focus.x+Math.sin(angle)*flat,focus.y+Math.sin(elevation)*radius,focus.z+Math.cos(angle)*flat);
    camera.lookAt(focus);
    const near=Math.max(.005,radius/3000);
    if(camera.near!==near){
      camera.near=near;
      camera.updateProjectionMatrix();
    }
  }
  function forward() {
    return new THREE.Vector3(Math.sin(flyAngle)*Math.cos(flyPitch),Math.sin(flyPitch),Math.cos(flyAngle)*Math.cos(flyPitch));
  }
  function setMode(next) {
    if(mode===next)return;
    if(mode==='walk'&&walker){
      scene.remove(walker.avatar);
      release(walker.avatar);
      const extras=walker.disposeExtras();
      if(extras)release(extras);
      walker.clearAnimations();
      walker=null;
    }
    if(next==='fly'){
      const direction=camera.getWorldDirection(new THREE.Vector3());
      flyAngle=Math.atan2(direction.x,direction.z);
      flyPitch=Math.asin(direction.y);
    }else if(next==='orbit'){
      const direction=camera.getWorldDirection(new THREE.Vector3()).negate();
      focus.copy(camera.position).addScaledVector(direction,-radius);
      direction.multiplyScalar(radius);
      radius=Math.max(direction.length(),.2);
      angle=Math.atan2(direction.x,direction.z);
      elevation=Math.asin(direction.y/radius);
      orbit();
    }
    mode=next;
    keys.clear();
    invalidate();
  }
  function adapt() {
    const {clientWidth:w,clientHeight:h}=stage;
    if(w<1||h<1)return;
    renderer.setSize(w,h,false);
    camera.aspect=w/h;
    camera.updateProjectionMatrix();
    invalidate();
  }
  function fit(object=subject,above=false) {
    if(!object)return;
    const playerPreview=Boolean(object.userData?.playerPreview);
    const box=object.isBox3?object:new THREE.Box3().setFromObject(object,playerPreview);
    if(box.isEmpty())return;
    setMode('orbit');
    box.getCenter(focus);
    const ball=box.getBoundingSphere(new THREE.Sphere());
    angle=above ? .18 : .58;
    elevation=above ? 1.03 : .36;
    // Keep an equal camera distance for ordinary adult and child models.
    const framingRadius=playerPreview?Math.max(ball.radius,1.55):ball.radius;
    radius=Math.max(framingRadius*2.9/Math.min(camera.aspect,1),.3);
    if(above){
      const flat=Math.cos(elevation);
      const back=new THREE.Vector3(Math.sin(angle)*flat,Math.sin(elevation),Math.cos(angle)*flat);
      const right=new THREE.Vector3(0,1,0).cross(back).normalize();
      const up=back.clone().cross(right);
      const tanY=Math.tan(THREE.MathUtils.degToRad(camera.fov*.5));
      const tanX=tanY*camera.aspect;
      let distance=0;
      for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){
        const corner=new THREE.Vector3(x,y,z).sub(focus);
        distance=Math.max(distance,corner.dot(back)+Math.abs(corner.dot(right))/tanX,
          corner.dot(back)+Math.abs(corner.dot(up))/tanY);
      }
      radius=Math.max(distance*1.15,.3);
      maxRadius=Math.max(radius*2,10000);
      camera.far=Math.max(maxRadius+ball.radius*3,16000);
    }
    camera.updateProjectionMatrix();
    const unit=10**Math.round(Math.log10(Math.max(ball.radius,.005)));
    grid.scale.setScalar(unit*.5);
    grid.position.set(focus.x,box.min.y-.002*unit,focus.z);
    orbit();
  }
  function lookAtPoint(point,distance){
    setMode('orbit');
    focus.copy(point);
    radius=distance;
    elevation=.48;
    orbit();
  }
  const raycaster=new THREE.Raycaster();
  function intersections(object,event,recursive){
    const box=canvas.getBoundingClientRect();
    const pointer=new THREE.Vector2((event.clientX-box.left)/box.width*2-1,-((event.clientY-box.top)/box.height*2-1));
    camera.updateMatrixWorld();
    raycaster.setFromCamera(pointer,camera);
    object.updateMatrixWorld(true);
    return raycaster.intersectObject(object,recursive);
  }
  function pick(object,event){
    return intersections(object,event,false)[0]?.point;
  }
  function applyWire(object){
    invalidate();
    object?.traverse(mesh=>{if(mesh.isMesh&&!mesh.userData.viewerOutline)for(const m of [mesh.material].flat())m.wireframe=wire;});
  }
  function setSubject(object,frame=true) {
    setMode('orbit');
    invalidate();
    if(subject){
      scene.remove(subject);
      release(subject);
    }
    subject=object;
    maxRadius=10000;
    camera.far=16000;
    camera.updateProjectionMatrix();
    if(subject){
      scene.add(subject);
      applyWire(subject);
      if(frame)fit();
    }
  }
  new ResizeObserver(adapt).observe(stage);
  const canvas=renderer.domElement;
  canvas.tabIndex=-1;
  canvas.addEventListener('contextmenu',event=>event.preventDefault());
  canvas.addEventListener('pointerdown',event=>{
    if(event.button>2)return;
    drag={id:event.pointerId,x:event.clientX,y:event.clientY,pan:event.button!==0||event.shiftKey};
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove',event=>{
    if(!drag||drag.id!==event.pointerId)return;
    const dx=event.clientX-drag.x,dy=event.clientY-drag.y;
    drag.x=event.clientX;drag.y=event.clientY;
    if(mode==='walk'){walker.turn(dx,dy);return;}
    if(mode==='fly'){
      invalidate();
      flyAngle-=dx*.005;
      flyPitch=THREE.MathUtils.clamp(flyPitch-dy*.005,-1.54,1.54);
      return;
    }
    if(drag.pan){
      const pan=radius*.0017;
      const right=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,0);
      const up=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,1);
      focus.addScaledVector(right,-pan*dx).addScaledVector(up,pan*dy);
    }else{
      angle-=dx*.008;
      elevation=THREE.MathUtils.clamp(elevation+dy*.008,-1.53,1.53);
    }
    orbit();
  });
  canvas.addEventListener('lostpointercapture',()=>drag=null);
  canvas.addEventListener('wheel',event=>{
    event.preventDefault();
    if(mode==='walk')walker.zoom(event.deltaY);
    else if(mode==='fly'){camera.position.addScaledVector(forward(),-event.deltaY*.1);invalidate();}
    else {radius=THREE.MathUtils.clamp(radius*Math.exp(event.deltaY*.0011),.005,maxRadius);orbit();}
  },{passive:false});
  window.addEventListener('blur',()=>{keys.clear();walker?.clearInput();});
  const moveKeys=['KeyW','KeyS','KeyA','KeyD','ShiftLeft','ShiftRight'];
  window.addEventListener('keydown',event=>{
    if(mode==='orbit'||event.target.closest?.('input,select,textarea,button,dialog')||event.ctrlKey||event.metaKey)return;
    if(mode==='walk'&&event.code==='Space'){
      if(!event.repeat&&!keys.has('Space')){
        keys.add('Space');
        if(walker.pressSpace(performance.now()))flightCallback?.(walker.isFlying());
      }
      event.preventDefault();
      return;
    }
    const valid=moveKeys.includes(event.code)||((mode==='fly'||walker?.isFlying())&&['KeyQ','KeyE'].includes(event.code));
    if(valid){
      keys.add(event.code);
      event.preventDefault();
    }
  });
  window.addEventListener('keyup',event=>keys.delete(event.code));
  renderer.setAnimationLoop(()=>{
    const delta=Math.min(clock.getDelta(),.06);
    if(animationCallback?.(delta))invalidate();
    const aura=subject?.equipment?.aura?.animate;
    if(aura){aura(delta);invalidate();}
    if(mode==='walk'){
      if(walker.update(delta,keys,camera))invalidate();
    }else if(mode==='fly'&&(keys.size||needsRender)){
      invalidate();
      const direction=forward();
      const right=new THREE.Vector3(direction.z,0,-direction.x).normalize().negate();
      const speed=(keys.has('ShiftLeft')||keys.has('ShiftRight')?390:100)*delta;
      camera.position.addScaledVector(direction,speed*(Number(keys.has('KeyW'))-Number(keys.has('KeyS'))));
      camera.position.addScaledVector(right,speed*(Number(keys.has('KeyD'))-Number(keys.has('KeyA'))));
      camera.position.y+=speed*(Number(keys.has('KeyE'))-Number(keys.has('KeyQ')));
      camera.lookAt(camera.position.clone().add(direction));
    }
    cameraTick+=delta;
    if(cameraCallback&&cameraTick>.15){
      cameraTick=0;
      cameraCallback({focus,position:mode==='walk'?walker.position:camera.position,radius,mode});
    }
    if(atmosphere.update(delta,camera))invalidate();
    if(needsRender){
      needsRender=false;
      renderer.render(scene,camera);
    }
  });
  orbit();
  function beginWalk(next){
    setMode('walk');
    walker=next;
    radius=24;
    scene.add(walker.avatar);
    walker.update(0,keys,camera);
    camera.near=.04;
    camera.updateProjectionMatrix();
    canvas.focus();
    invalidate();
  }
  return {fit,setSubject,setMode,applyWire,lookAtPoint,pick,intersections,beginWalk,invalidate,redraw:adapt,
    gpuName,software,compressedDDS,maxTextureSize:renderer.capabilities.maxTextureSize,
    setWalkerModel(object,fitSize){
      if(!walker){if(object)release(object);return;}
      const previous=walker.setModel(object,fitSize);
      if(previous)release(previous);
      applyWire(walker.avatar);
    },
    focusCanvas(){canvas.focus();},
    onWalkerFlight(callback){flightCallback=callback;},
    setWalkerAnimations(clips){walker?.setAnimations(clips);},
    onAnimation(callback){animationCallback=callback;},
    setAtmosphere(data){atmosphere.set(data);invalidate();},
    setAtmosphereMotion(value){atmosphere.setMotion(value);},
    screenshot(){
      renderer.render(scene,camera);
      return new Promise(resolve=>canvas.toBlob(resolve));
    },
    navigationPoint(){return (mode==='fly'?camera.position:mode==='walk'?walker.position:focus).clone();},
    heading(){const d=camera.getWorldDirection(new THREE.Vector3());return Math.atan2(d.x,d.z);},
    setQuality(value){
      const scale=value==='fast'?.78:1;
      const limit=value==='sharp'?1.65:1;
      renderer.setPixelRatio(scale*Math.min(window.devicePixelRatio,limit));
      adapt();
    },
    setWire(value){wire=value;applyWire(subject);},
    setGrid(value){grid.visible=value;invalidate();},
    onCamera(callback){cameraCallback=callback;}
  };
}
