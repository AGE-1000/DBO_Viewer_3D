import * as THREE from './three.module.min.js';
import {GLTFExporter} from './GLTFExporter.js';

function canvasFor(width,height){
  const canvas=document.createElement('canvas');
  canvas.width=width;
  canvas.height=height;
  return canvas;
}

function drawTexture(ctx,texture,width,height){
  let image=texture.image;
  if(image.data){
    const rgba=image.data;
    const source=canvasFor(image.width,image.height);
    source.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba),image.width,image.height),0,0);
    image=source;
  }
  ctx.save();
  if(texture.flipY){
    ctx.translate(0,height);
    ctx.scale(1,-1);
  }
  ctx.drawImage(image,0,0,width,height);
  ctx.restore();
}

export function exportName(name){
  return name.replace(/[^\p{L}\p{N}_.-]+/gu,'_').replace(/^[.]+|[.]+$/g,'')||'model';
}

export function textureCanvas(texture,overlay){
  if(!texture.image?.width||!texture.image?.height||texture.isCompressedTexture){
    throw new Error('Nie można zapisać obrazu tekstury: '+texture.name);
  }
  const {width,height}=texture.image;
  const canvas=canvasFor(width,height),ctx=canvas.getContext('2d');
  drawTexture(ctx,texture,width,height);
  if(overlay)drawTexture(ctx,overlay,width,height);
  return canvas;
}

export function readGlbDocument(buffer){
  const view=new DataView(buffer);
  if(view.byteLength<20||view.getUint32(0,true)!==0x46546c67||view.getUint32(4,true)!==2||
    view.getUint32(8,true)!==view.byteLength||view.getUint32(16,true)!==0x4e4f534a){
    throw new Error('Nieprawidłowy plik GLB 2.0.');
  }
  const size=view.getUint32(12,true);
  if(size>view.byteLength-20)throw new Error('Niekompletny plik GLB.');
  return JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,size)));
}

export async function makeGlb(model,animations){
  const materials=new Set();
  const outlines=[];
  model.traverse(object=>{
    if(object.userData.viewerOutline){
      outlines.push([object,object.visible]);
      return;
    }
    if(!object.matrixAutoUpdate)object.matrix.decompose(object.position,object.quaternion,object.scale);
    if(object.isMesh)for(const material of [object.material].flat())materials.add(material);
  });
  const prepared=new Map(),swaps=[],owned=new Set(),layerTextures=new Map();
  try{
    for(const [object] of outlines)object.visible=false;
    for(const material of materials){
      if(material.userData.layerTextures){
        layerTextures.set(material,material.userData.layerTextures);
        delete material.userData.layerTextures;
      }
      for(const slot of ['map','normalMap','emissiveMap','aoMap','metalnessMap','roughnessMap','lightMap','bumpMap']){
        const base=material[slot],overlay=slot==='map'&&material.faceLayer;
        if(!base)continue;
        let texture=!overlay&&prepared.get(base);
        if(!texture){
          const canvas=textureCanvas(base,overlay);
          texture=new THREE.Texture().copy(base);
          texture.source=new THREE.Source(canvas);
          texture.flipY=false;
          owned.add(texture);
          if(!overlay)prepared.set(base,texture);
        }
        swaps.push([material,slot,base]);
        material[slot]=texture;
      }
    }
    const exporter=new GLTFExporter();
    const glb=await exporter.parseAsync(model,{binary:true,animations});
    const document=readGlbDocument(glb);
    const images=document.images??[];
    if(images.some(image=>!Number.isInteger(image.bufferView))||
      swaps.some(([,slot])=>slot==='map')&&!images.length){
      throw new Error('Eksport nie zapisał tekstur wewnątrz GLB.');
    }
    return {glb,images:images.length};
  }finally{
    for(const [material,slot,base] of swaps)material[slot]=base;
    for(const [material,textures] of layerTextures)material.userData.layerTextures=textures;
    for(const texture of owned)texture.dispose();
    for(const [object,visible] of outlines)object.visible=visible;
  }
}

export function glbTextureFiles(glb){
  const document=readGlbDocument(glb);
  const images=document.images??[],view=new DataView(glb);
  if(!images.length)return [];
  const binary=20+view.getUint32(12,true);
  if(binary+8>view.byteLength||view.getUint32(binary+4,true)!==0x004e4942){
    throw new Error('Brak danych binarnych tekstur w GLB.');
  }
  return images.map((image,index)=>{
    const buffer=document.bufferViews?.[image.bufferView];
    const start=binary+8+(buffer?.byteOffset??0);
    if(!buffer||start+buffer.byteLength>glb.byteLength)throw new Error('Niekompletny obraz w GLB.');
    const ext=image.mimeType==='image/jpeg'?'jpg':image.mimeType==='image/webp'?'webp':'png';
    const textureName=document.textures?.find(texture=>texture.source===index&&texture.name)?.name;
    const name=exportName((image.name||textureName||'tekstura').replace(/\.[a-z0-9]+$/i,''));
    return {name:'textures/'+(index+1)+'_'+name+'.'+ext,data:glb.slice(start,start+buffer.byteLength)};
  });
}
