import * as THREE from './three.module.min.js';
import {exportName,textureCanvas} from './model-export.js';

function pngImage(texture,overlay){
  return new Promise((resolve,reject)=>{
    textureCanvas(texture,overlay).toBlob(blob=>{
      if(blob)resolve(blob);
      else reject(new Error('Nie udało się zapisać obrazu PNG.'));
    },'image/png');
  });
}

export async function makeObjFiles(model,name,signal){
  const obj=['mtllib '+name+'.mtl\n'],mtl=[],images=[],imageNames=new Map(),materials=new Map();
  const world=new THREE.Vector3(),normal=new THREE.Vector3(),uv=new THREE.Vector2(),normalMatrix=new THREE.Matrix3();
  let vertexBase=1,uvBase=1,normalBase=1,triangles=0,meshIndex=0;
  async function saveImage(texture,overlay){
    const key=texture.uuid+(overlay?.uuid??'');
    if(imageNames.has(key))return imageNames.get(key);
    const stem=exportName((texture.name||'tekstura').replace(/\.[a-z0-9]+$/i,''));
    const filename='textures/'+(images.length+1)+'_'+stem+'.png';
    const data=await pngImage(texture,overlay);
    signal.throwIfAborted();
    images.push({name:filename,data});
    imageNames.set(key,filename);
    return filename;
  }
  async function saveMaterial(material){
    if(materials.has(material))return materials.get(material);
    const label='material_'+(materials.size+1);
    materials.set(material,label);
    const color=(material.color??new THREE.Color(1,1,1)).getRGB(new THREE.Color(),THREE.SRGBColorSpace);
    const lines=['newmtl '+label,'Kd '+color.toArray().join(' '),'d '+material.opacity,'illum 2'];
    if(material.map){
      const base=await saveImage(material.map,material.faceLayer);
      lines.push('map_Kd '+base);
      if(material.transparent||material.alphaTest>0)lines.push('map_d -imfchan m '+base);
    }
    if(material.normalMap)lines.push('norm '+await saveImage(material.normalMap));
    if(material.bumpMap)lines.push('map_Bump '+await saveImage(material.bumpMap));
    if(material.emissiveMap)lines.push('map_Ke '+await saveImage(material.emissiveMap));
    mtl.push(lines.join('\n')+'\n');
    return label;
  }
  model.updateMatrixWorld(true);
  const meshes=[];
  model.traverseVisible(mesh=>{
    if(mesh.isMesh&&!mesh.userData.viewerOutline&&mesh.geometry.getAttribute('position'))meshes.push(mesh);
  });
  for(const mesh of meshes){
    signal.throwIfAborted();
    const geometry=mesh.geometry,positions=geometry.getAttribute('position');
    const index=geometry.index,streamLength=index?.count??positions.count,draw=geometry.drawRange;
    const flip=mesh.matrixWorld.determinant()<0;
    const lines=['o '+exportName(mesh.name||'mesh')+'_'+(++meshIndex)];
    let normals=geometry.getAttribute('normal');
    if(mesh.isSkinnedMesh||mesh.morphTargetInfluences?.some(weight=>weight!==0)){
      const posed=new THREE.BufferGeometry(),points=new Float32Array(positions.count*3);
      for(let i=0;i<positions.count;i++)mesh.getVertexPosition(i,world).toArray(points,i*3);
      posed.setAttribute('position',new THREE.BufferAttribute(points,3));
      posed.setIndex(index);
      posed.computeVertexNormals();
      normals=posed.getAttribute('normal');
    }
    normalMatrix.getNormalMatrix(mesh.matrixWorld);
    for(let i=0;i<positions.count;i++){
      mesh.getVertexPosition(i,world).applyMatrix4(mesh.matrixWorld);
      lines.push('v '+world.x+' '+world.y+' '+world.z);
      if(normals){
        normal.fromBufferAttribute(normals,i).applyNormalMatrix(normalMatrix);
        lines.push('vn '+normal.x+' '+normal.y+' '+normal.z);
      }
    }
    const groups=geometry.groups.length?geometry.groups:[{start:0,count:streamLength,materialIndex:0}];
    for(const group of groups){
      const material=Array.isArray(mesh.material)?mesh.material[group.materialIndex]:mesh.material;
      if(!material?.visible)continue;
      const start=Math.max(group.start,draw.start);
      const end=Math.min(group.start+group.count,draw.start+draw.count,streamLength);
      if(end-start<3)continue;
      const label=await saveMaterial(material);
      const channel=material.map?.channel??0;
      const coords=geometry.getAttribute(channel?'uv'+channel:'uv');
      if(coords){
        if(material.map?.matrixAutoUpdate)material.map.updateMatrix();
        for(let i=0;i<coords.count;i++){
          uv.fromBufferAttribute(coords,i);
          if(material.map)uv.applyMatrix3(material.map.matrix);
          lines.push('vt '+uv.x+' '+(1-uv.y));
        }
      }
      lines.push('usemtl '+label);
      const faceIndex=at=>{
        const i=index?index.getX(at):at;
        const vertex=vertexBase+i;
        if(!coords&&!normals)return vertex;
        return vertex+'/'+(coords?uvBase+i:'')+(normals?'/'+(normalBase+i):'');
      };
      for(let p=start;p+2<end;p+=3){
        lines.push('f '+faceIndex(p)+' '+faceIndex(p+(flip?2:1))+' '+faceIndex(p+(flip?1:2)));
        triangles++;
      }
      if(coords)uvBase+=coords.count;
    }
    obj.push(lines.join('\n')+'\n');
    vertexBase+=positions.count;
    if(normals)normalBase+=positions.count;
  }
  if(!triangles)throw new Error('Model nie zawiera trójkątów do zapisania w OBJ.');
  return {files:[{name:name+'.obj',data:new Blob(obj)},{name:name+'.mtl',data:mtl.join('\n')},...images],images:images.length};
}
