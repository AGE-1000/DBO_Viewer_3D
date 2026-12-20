function faceKey(row){
  return row.getAttribute('TYPE')?.trim()+':'+row.getAttribute('COLOR_TYPE')?.trim();
}

export function transformationFace(path,name){
  return /(?:^|\/)a_pure_majin\.dff$/i.test(path??'')&&/^a_p_majin_fskin(?:\.dds)?$/i.test(name)?
    'A_P_majin_FACE01':null;
}

export function readFaceLayers(xml){
  const document=new DOMParser().parseFromString(xml,'application/xml');
  const layers=new Map();
  for(const type of document.querySelectorAll('DEFAULT_ITEM_PROPERTY > CHARACTER_TYPE')){
    const overlays=new Map();
    for(const row of type.querySelectorAll('FACE_MULTI_TEXTURE > DATA')){
      const name=row.getAttribute('TEX_NAME')?.trim();
      if(name)overlays.set(faceKey(row),name);
    }
    for(const row of type.querySelectorAll('FACE_BASE_TEXTURE > DATA')){
      const base=row.getAttribute('TEX_NAME')?.trim().toLowerCase();
      const overlay=overlays.get(faceKey(row))??overlays.get(row.getAttribute('TYPE')?.trim()+':1');
      if(base&&overlay&&!layers.has(base))layers.set(base,overlay);
    }
  }
  return layers;
}

export function applyFaceLayer(material,texture){
  texture.updateMatrix();
  material.faceLayer=texture;
  material.onBeforeCompile=shader=>{
    shader.uniforms.dboFaceLayer={value:texture};
    shader.uniforms.dboFaceTransform={value:texture.matrix};
    shader.vertexShader='uniform mat3 dboFaceTransform;\nvarying vec2 vDboFaceUv;\n'+shader.vertexShader.replace(
      '#include <uv_vertex>','#include <uv_vertex>\nvDboFaceUv = (dboFaceTransform * vec3(uv, 1.0)).xy;');
    shader.fragmentShader='uniform sampler2D dboFaceLayer;\nvarying vec2 vDboFaceUv;\n'+shader.fragmentShader.replace(
      '#include <map_fragment>',
      '#include <map_fragment>\nvec4 dboFace = texture2D(dboFaceLayer, vDboFaceUv);\n'+
      'diffuseColor.rgb = mix(diffuseColor.rgb, dboFace.rgb * diffuse, dboFace.a);');
  };
  material.needsUpdate=true;
}
