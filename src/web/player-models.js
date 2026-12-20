import * as THREE from './three.module.min.js';

const youngForms={
  a_hch_h_m:'Człowiek · chłopiec',
  a_hch_h_f:'Człowiek · dziewczynka',
  a_mch_m_m:'Majin · chłopiec',
  a_mch_m_f:'Majin · dziewczynka',
  a_nch_n_o_s1:'Młody Nameczanin'
};

function playerKey(item){
  if(item?.group!=='players')return '';
  return item.path.toLowerCase().split('/').at(-1).replace(/\.dff$/,'')
    .replace(/^a_nch_n_o_s\d+$/,'a_nch_n_o_s1');
}

export function youngPlayerLabel(item){
  const key=playerKey(item);
  return Object.hasOwn(youngForms,key)?youngForms[key]:'';
}

export function withYoungMajin(entries,shapes){
  if(!shapes.a_mch_m_m||entries.some(item=>playerKey(item)==='a_mch_m_m'))return entries;
  const shared=entries.find(item=>playerKey(item)==='a_maj_m_m');
  if(!shared)return entries;
  const child={...shared,originalPath:shared.path,path:shared.path.replace(/a_maj_m_m\.dff$/i,'a_mch_m_m.dff'),
    name:'a_mch_m_m.dff'};
  const at=entries.indexOf(shared)+1;
  return [...entries.slice(0,at),child,...entries.slice(at)];
}

export function applySkinProportions(bones,inverses){
  const matrix=new THREE.Matrix4();
  return inverses.map((inverse,i)=>{
    const scale=bones[i].userData.bodyScale;
    return scale?inverse.clone().premultiply(matrix.makeScale(...scale)):inverse;
  });
}

export function shapeYoungPlayer(model,item,profiles){
  const key=playerKey(item);
  if(!Object.hasOwn(youngForms,key))return model;
  const profile=profiles[key];
  model.userData.youngPlayer=true;
  model.scale.fromArray(profile?.scale??[.65,.65,.65]);
  const rig=model.animationRig;
  if(profile?.offset)model.position.fromArray(profile.offset);
  if(!rig||profile?.bones.length!==rig.bones.length)return model;

  // The game scales a bone's skin matrix independently and adjusts its
  // descendants' offsets using the parent's length and width.
  for(const [index,bone] of rig.bones.entries()){
    const [length,width]=profile.bones[index];
    bone.userData.bodyScale=[length,width,width];
  }
  for(const bone of rig.bones){
    const scale=bone.parent?.userData.bodyScale;
    if(!scale)continue;
    bone.userData.translationScale=scale;
    bone.position.set(bone.position.x*scale[0],bone.position.y*scale[1],bone.position.z*scale[2]);
  }
  const skeletons=new Set();
  model.traverse(node=>{if(node.isSkinnedMesh)skeletons.add(node.skeleton);});
  for(const skeleton of skeletons){
    skeleton.boneInverses=applySkinProportions(skeleton.bones,skeleton.boneInverses);
  }
  model.updateMatrixWorld(true);
  return model;
}
