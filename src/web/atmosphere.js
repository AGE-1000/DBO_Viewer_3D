import * as THREE from './three.module.min.js';

export function readFieldAtmosphere(buffer,config){
  const start=64+4*(config.tiles*2)**2;
  const view=new DataView(buffer);
  if(start+154>view.byteLength)return null;
  const rgb=offset=>Array.from(new Uint8Array(buffer,offset,3),value=>value/255);
  const float=offset=>view.getFloat32(offset,true);
  const vector=offset=>[float(offset),float(offset+4),float(offset+8)];
  const mode=view.getInt32(start+12,true),near=float(start+4),far=float(start+8);
  if(mode<0||mode>2||!Number.isFinite(near)||!Number.isFinite(far)||near<0||far<=near||far>100000)return null;
  const readName=offset=>{
    const bytes=new Uint8Array(buffer,offset,10);
    const name=String.fromCharCode(...bytes).split('\0',1)[0].toLowerCase();
    return /^[a-z\d_.-]*$/.test(name)?name==='null'?'':name:null;
  };
  const validColor=values=>values.every(value=>Number.isFinite(value)&&value>=0&&value<=4);
  // The newer layout carries an extra sky value between the mode and colors.
  for(const firstColor of [start+20,start+16]){
    const text=firstColor+12,light=text+42;
    if(light+100>view.byteLength)continue;
    const names=[readName(text),readName(text+14),readName(text+24)];
    const speeds=[float(text+10),float(text+34),float(text+38)];
    const ambient=vector(light);
    if(names.some(name=>name===null)||!speeds.every(value=>Number.isFinite(value)&&Math.abs(value)<=10)||
      !validColor(ambient))continue;
    const directional=[];
    for(let i=0;i<3;i++){
      const offset=light+16+i*28, color=vector(offset),angles=vector(offset+16);
      if(!validColor(color)||!angles.every(value=>Number.isFinite(value)&&Math.abs(value)<=720))break;
      directional.push({color,angles});
    }
    if(directional.length!==3)continue;
    if(mode!==2)names[0]='';
    return {fog:{color:rgb(start),near,far},mode,
      gradient:[rgb(firstColor),rgb(firstColor+4),rgb(firstColor+8)],
      ambient,directional,layers:names.map((name,i)=>({name,speed:speeds[i]}))};
  }
  return null;
}

const rgbColor=(rgb,space)=>new THREE.Color().setRGB(...rgb,space);
const toSkyColor=rgb=>rgbColor(rgb,THREE.SRGBColorSpace);

function layerUniforms(){
  return {base:{value:null},cloud1:{value:null},cloud2:{value:null},
    layers:{value:new THREE.Vector3()},scroll:{value:new THREE.Vector3()}};
}

export function createAtmosphere(scene,previewLights){
  const fog=new THREE.Fog(0xffffff,1,1000);
  const ambient=new THREE.AmbientLight(0xffffff,2);
  const directional=Array.from({length:3},()=>new THREE.DirectionalLight(0xffffff,2.1));
  const lights=[ambient,...directional];
  for(const light of lights)light.visible=false;
  scene.add(...lights);
  const first=layerUniforms(),second=layerUniforms();
  const uniforms={top:{value:new THREE.Color()},middle:{value:new THREE.Color()},bottom:{value:new THREE.Color()},
    horizon:{value:fog.color},blend:{value:1}};
  for(const [suffix,layer] of [['A',first],['B',second]]){
    for(const [name,value] of Object.entries(layer))uniforms[name+suffix]=value;
  }
  const material=new THREE.ShaderMaterial({
    side:THREE.BackSide,depthTest:false,depthWrite:false,toneMapped:false,uniforms,
    vertexShader:`
      varying vec3 skyDirection;
      void main(){
        skyDirection=position;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
      }`,
    fragmentShader:`
      varying vec3 skyDirection;
      uniform vec3 top,middle,bottom,horizon;
      uniform sampler2D baseA,cloud1A,cloud2A,baseB,cloud1B,cloud2B;
      uniform vec3 layersA,layersB,scrollA,scrollB;
      uniform float blend;
      vec3 paint(vec3 color,vec2 uv,sampler2D base,sampler2D cloud1,sampler2D cloud2,vec3 layers,vec3 scroll){
        if(layers.x>0.0)color=texture2D(base,uv+vec2(scroll.x,0.0)).rgb;
        if(layers.y>0.0){
          vec4 texel=texture2D(cloud1,uv+vec2(scroll.y,0.0));
          color=mix(color,texel.rgb,texel.a);
        }
        if(layers.z>0.0){
          vec4 texel=texture2D(cloud2,uv+vec2(scroll.z,0.0));
          color=mix(color,texel.rgb,texel.a);
        }
        return color;
      }
      void main(){
        vec3 direction=normalize(skyDirection);
        float height=max(0.0,asin(clamp(direction.y,-1.0,1.0))*0.63661977);
        vec2 uv=vec2(0.5+atan(direction.x,direction.z)*0.15915494,height);
        vec3 gradient=mix(mix(bottom,middle,smoothstep(0.0,0.36,height)),top,smoothstep(0.28,1.0,height));
        vec3 color=paint(gradient,uv,baseB,cloud1B,cloud2B,layersB,scrollB);
        if(blend<1.0){
          vec3 old=paint(gradient,uv,baseA,cloud1A,cloud2A,layersA,scrollA);
          color=mix(old,color,blend);
        }
        color=mix(horizon,color,smoothstep(0.0,0.13,height));
        gl_FragColor=vec4(color,1.0);
        #include <colorspace_fragment>
      }`
  });
  const sky=new THREE.Mesh(new THREE.SphereGeometry(1,32,16),material);
  sky.visible=false;
  sky.frustumCulled=false;
  sky.renderOrder=-10000;
  scene.add(sky);
  let from=null,target=null,elapsed=0,clock=0,previousLayers=[];
  let motion=true;
  const gradients=[uniforms.top.value,uniforms.middle.value,uniforms.bottom.value];
  const axis=new THREE.Euler(0,0,0,'YXZ');
  function applyLayers(uniform, layers, time){
    for(const [i,name] of ['base','cloud1','cloud2'].entries()){
      const layer=layers[i];
      uniform[name].value=layer?.texture??null;
      uniform.layers.value.setComponent(i,Number(Boolean(layer?.texture)));
      const speed=layer?.speed??0;
      uniform.scroll.value.setComponent(i,time*speed%1);
    }
  }
  function display(profile,t){
    fog.color.copy(from.fog.color).lerp(profile.fog.color,t);
    fog.near=THREE.MathUtils.lerp(from.fog.near,profile.fog.near,t);
    fog.far=THREE.MathUtils.lerp(from.fog.far,profile.fog.far,t);
    gradients.forEach((value,i)=>value.copy(from.gradient[i]).lerp(profile.gradient[i],t));
    ambient.color.copy(from.ambient).lerp(profile.ambient,t);
    directional.forEach((light,i)=>{
      light.color.copy(from.directional[i].color).lerp(profile.directional[i].color,t);
      light.position.copy(from.directional[i].position).lerp(profile.directional[i].position,t);
    });
  }
  function sample(){
    return {fog:{color:fog.color.clone(),near:fog.near,far:fog.far},
      gradient:gradients.map(color=>color.clone()),ambient:ambient.color.clone(),
      directional:directional.map(light=>({color:light.color.clone(),position:light.position.clone()}))};
  }
  function set(data){
    if(!data){
      from=target=null;
      previousLayers=[];
      clock=0;
      applyLayers(first,[],0);
      applyLayers(second,[],0);
      scene.fog=null;
      sky.visible=false;
      for(const light of lights)light.visible=false;
      for(const light of previewLights)light.visible=true;
      return;
    }
    const profile={...data,fog:{...data.fog,color:toSkyColor(data.fog.color)},gradient:data.gradient.map(toSkyColor),
      ambient:rgbColor(data.ambient),directional:data.directional.map(({color,angles})=>{
        axis.set(THREE.MathUtils.degToRad(angles[0]),THREE.MathUtils.degToRad(angles[1]),0,'YXZ');
        return {color:rgbColor(color),position:new THREE.Vector3(0,0,-1).applyEuler(axis)};
      })};
    from=target?sample():profile;
    previousLayers=target?.layers??profile.layers;
    elapsed=target?0:1;
    target=profile;
    uniforms.blend.value=elapsed;
    applyLayers(first,previousLayers,clock);
    applyLayers(second,profile.layers,clock);
    display(profile,elapsed);
    scene.fog=fog;
    sky.visible=profile.mode>0;
    for(const light of previewLights)light.visible=false;
    for(const light of lights)light.visible=true;
  }
  return {set,setMotion(value){motion=value;},
    update(delta,camera){
      if(!target)return false;
      sky.position.copy(camera.position);
      sky.scale.setScalar(camera.far*.5);
      const transitioning=elapsed<1;
      if(transitioning){
        elapsed=Math.min(1,elapsed+delta*.8);
        const t=THREE.MathUtils.smoothstep(elapsed,0,1);
        uniforms.blend.value=t;
        display(target,t);
        if(elapsed===1)previousLayers=[];
      }
      const scrolling=motion&&sky.visible&&[...previousLayers,...target.layers].some(layer=>layer.texture&&layer.speed);
      if(scrolling||transitioning){
        if(scrolling)clock+=delta;
        applyLayers(first,previousLayers,clock);
        applyLayers(second,target.layers,clock);
      }
      return transitioning||scrolling;
    }
  };
}
