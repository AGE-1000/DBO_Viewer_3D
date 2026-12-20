import * as THREE from './three.module.min.js';
import {disposeTexture} from './viewport.js';
import {makeTexture} from './textures.js';
import {bindText} from './i18n.js';

const $=id=>document.getElementById(id);
const slots=['map','normalMap','bumpMap','envMap'];
function modelMeshes(object){
  const meshes=[];
  const aura=object?.equipment?.aura;
  function collect(node){
    if(node.userData.viewerOutline||(aura?.animate&&node===aura.gear))return;
    if(node.isMesh)meshes.push(node);
    for(const child of node.children)collect(child);
  }
  if(object)collect(object);
  return meshes;
}
function materials(object){
  const found=new Set();
  for(const mesh of modelMeshes(object)){
    for(const material of [mesh.material].flat())found.add(material);
  }
  return [...found];
}
async function setTexture(material,slot,file,isCurrent=()=>true){
  const extension=file.name.match(/\.[^.]+$/)?.[0].toLowerCase();
  const texture=await makeTexture(new Response(file,{headers:{'X-Asset-Name':extension??''}}));
  if(!isCurrent()){disposeTexture(texture);return false;}
  texture.name=file.name;
  if(slot==='normalMap'||slot==='bumpMap')texture.colorSpace=THREE.NoColorSpace;
  if(slot==='envMap'){
    texture.mapping=THREE.EquirectangularReflectionMapping;
    texture.wrapS=texture.wrapT=THREE.ClampToEdgeWrapping;
  }
  material.editorOriginals??=new Map();
  if(material.editorOriginals.has(slot)){
    if(material[slot]!==material.editorOriginals.get(slot))disposeTexture(material[slot]);
  }else{
    material.editorOriginals.set(slot,material[slot]);
    if(material[slot])material.userData.layerTextures=[...(material.userData.layerTextures??[]),material[slot]];
  }
  material[slot]=texture;
  material.needsUpdate=true;
  return true;
}

export async function applyMaterialEdits(object,edits,signal){
  const target=materials(object);
  for(const [index,entry] of edits){
    signal.throwIfAborted();
    const material=target[index];
    if(!material)continue;
    for(const slot of slots)if(entry.files[slot])await setTexture(material,slot,entry.files[slot]);
    if(material.isMeshStandardMaterial){
      material.bumpScale=entry.bump;
      material.envMapIntensity=entry.reflection;
    }
  }
}

export function setupMaterialEditor(view){
  const panel=$('material-dialog'),selector=$('material-index');
  const edits=new Map();
  const outline=new Set();
  let model=null,revision=0;
  function refresh(){
    const set=materials(model);
    const previous=selector.value;
    selector.replaceChildren(...set.map((m,i)=>new Option(m.userData.textureName||m.map?.name||m.name||String(i+1),String(i))));
    if(previous!==''&&Number(previous)<set.length)selector.value=previous;
    const material=set[Number(selector.value)];
    $('material-bump').disabled=$('material-reflection').disabled=!material?.isMeshStandardMaterial;
    $('material-bump').value=material?.bumpScale??1;
    $('material-reflection').value=material?.envMapIntensity??1;
  }
  function changeOutline(){
    for(const shell of outline){
      shell.removeFromParent();
      shell.material.dispose();
    }
    outline.clear();
    const amount=Number($('outline-width').value);
    if(!model||amount<=0){view.invalidate();return;}
    const size=new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3()).length();
    for(const mesh of modelMeshes(model)){
      if(!mesh.geometry.getAttribute('normal'))continue;
      const material=new THREE.MeshBasicMaterial({color:$('outline-color').value,side:THREE.BackSide});
      material.onBeforeCompile=shader=>{
        shader.uniforms.dboOutline={value:Math.max(size,1e-4)*amount/1000};
        shader.vertexShader='uniform float dboOutline;\n'+shader.vertexShader.replace(
          '#include <begin_vertex>','#include <begin_vertex>\ntransformed+=normalize(normal)*dboOutline;');
      };
      const shell=mesh.isSkinnedMesh?new THREE.SkinnedMesh(mesh.geometry,material):new THREE.Mesh(mesh.geometry,material);
      if(shell.isSkinnedMesh)shell.bind(mesh.skeleton,mesh.bindMatrix);
      shell.userData.viewerOutline=true;
      shell.frustumCulled=false;
      shell.raycast=()=>{};
      mesh.add(shell);
      outline.add(shell);
    }
    view.invalidate();
  }
  function editRecord(material){
    if(!edits.has(material))edits.set(material,{files:{},bump:material.bumpScale??1,reflection:material.envMapIntensity??1});
    return edits.get(material);
  }
  $('materials').addEventListener('click',()=>{refresh();if(!panel.open)panel.show();});
  $('material-close').addEventListener('click',()=>panel.close());
  selector.addEventListener('change',()=>{revision++;refresh();});
  $('material-bump').addEventListener('input',()=>{
    const material=materials(model)[Number(selector.value)];
    if(material){material.bumpScale=Number($('material-bump').value);editRecord(material).bump=material.bumpScale;view.invalidate();}
  });
  $('material-reflection').addEventListener('input',()=>{
    const material=materials(model)[Number(selector.value)];
    if(material){material.envMapIntensity=Number($('material-reflection').value);editRecord(material).reflection=material.envMapIntensity;view.invalidate();}
  });
  for(const id of ['outline-width','outline-color'])$(id).addEventListener('input',changeOutline);
  $('material-files').addEventListener('change',async event=>{
    const [file]=event.target.files;
    event.target.value='';
    const object=model,material=materials(model)[Number(selector.value)],slot=$('material-slot').value;
    if(!file||!material)return;
    if(slot!=='map'&&!material.isMeshStandardMaterial){bindText($('material-status'),'Materiał nie obsługuje tego typu mapy.');return;}
    if(file.size>32<<20){bindText($('material-status'),'Plik tekstury jest zbyt duży.');return;}
    const request=++revision;
    try{
      if(!await setTexture(material,slot,file,()=>model===object&&revision===request))return;
      editRecord(material).files[slot]=file;
      if(revision===request)bindText($('material-status'),file.name);
      view.invalidate();
    }catch(error){if(revision===request)bindText($('material-status'),error.message);}
  });
  $('material-open').addEventListener('click',()=>$('material-files').click());
  return {
    setModel(object){
      if(model===object)return;
      model=object;
      ++revision;
      edits.clear();
      for(const shell of outline){shell.removeFromParent();shell.material.dispose();}
      outline.clear();
      selector.value='';
      $('outline-width').value='0';
      $('materials').hidden=!object;
      if(!object&&panel.open)panel.close();
      bindText($('material-status'),'');
    },
    snapshot(){return materials(model).flatMap((material,index)=>{
      const entry=edits.get(material);
      return entry?[[index,{...entry,files:{...entry.files}}]]:[];
    });}
  };
}
