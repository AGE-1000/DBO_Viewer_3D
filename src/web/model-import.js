import {LoadingManager} from './three.module.min.js';
import {GLTFLoader} from './GLTFLoader.js';
import {readGlbDocument} from './model-export.js';
import {t} from './i18n.js';

export async function loadGltf(buffer,binary,files){
  const content=binary?buffer:new TextDecoder().decode(buffer);
  const document=binary?readGlbDocument(content):JSON.parse(content);
  const manager=new LoadingManager(),resolved=new Map(),urls=new Map();
  try{
    for(const entry of [...(document.buffers??[]),...(document.images??[])]){
      if(entry.uri===undefined)continue;
      const uri=entry.uri;
      if(typeof uri!=='string')throw new Error('Nieprawidłowa ścieżka w glTF.');
      if(/^data:/i.test(uri)||resolved.has(uri))continue;
      const name=decodeURIComponent(uri.split(/[?#]/)[0]).split(/[\/\\]/).at(-1);
      if(!name||/^(?:[a-z][a-z\d+.-]*:|[\/\\]{1,2})/i.test(uri)){
        throw new Error('glTF wymaga lokalnych plików tekstur i danych.');
      }
      const matches=files.filter(file=>file.name.toLowerCase()===name.toLowerCase());
      if(matches.length!==1){
        throw new Error(t(matches.length?'Wybierz jedną kopię pliku glTF: {0}':'Brakuje pliku glTF: {0}',name));
      }
      const file=matches[0];
      if(!urls.has(file))urls.set(file,URL.createObjectURL(file));
      resolved.set(uri,urls.get(file));
    }
    manager.setURLModifier(url=>{
      if(resolved.has(url))return resolved.get(url);
      if(/^(?:blob:|data:)/i.test(url))return url;
      throw new Error('glTF wymaga lokalnych plików tekstur i danych.');
    });
    const result=await new GLTFLoader(manager).parseAsync(content,'');
    return {object:result.scene,animations:result.animations,images:document.images?.length??0};
  }finally{
    for(const url of urls.values())URL.revokeObjectURL(url);
  }
}
