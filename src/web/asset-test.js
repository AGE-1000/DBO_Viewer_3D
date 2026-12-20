import {animationCandidates,HAnimSkeletonMismatch,matchingAnimations,readHAnim} from './animation.js';
import {parseBsp,parseDff} from './rw.js';
import {makeTexture} from './textures.js';
import {bindUvAnimations,findObjectUvFile,readUvDictionary} from './uv-animation.js';
import {matchingBsp,readField,readWorldConfig} from './world.js';
import {disposeTexture,release} from './viewport.js';
import {downloadFile} from './map-tools.js';
import {bindText,number,t} from './i18n.js';

const $=id=>document.getElementById(id);
const actors=new Set(['players','characters','npcs','mobs']);
const expectsAnimation=item=>actors.has(item.group)&&!/^character\/mesh_candy\//i.test(item.path);
const stem=path=>path.toLowerCase().split('/').at(-1).replace(/\.[a-z0-9]+$/,'');
const clean=value=>String(value).replace(/[\r\n\t]/g,' ');

export function setupAssetTest({catalog,read,fields,texture,attachTextures,attachLightMaps,loadEffect}){
  const dialog=$('test-dialog'),progress=$('test-progress');
  let running=null,report=null;

  async function inspectModel(item,context,signal,details,warnings){
    const data=await read(item,signal);
    const bsp=/\.bsp$/i.test(item.path);
    const effect=item.group==='effects';
    const model=bsp?parseBsp(data):parseDff(data,{animation:true,effect,showFrames:true});
    try{
      const {applied,missing,missingNames,missingOverlays,textureErrors}=await attachTextures(model,item,signal);
      signal.throwIfAborted();
      const materials=new Set();
      let meshes=0,triangles=0;
      model.traverse(object=>{
        if(!object.isMesh)return;
        meshes++;
        triangles+=(object.geometry.index?.count??object.geometry.getAttribute('position').count)/3;
        for(const material of [object.material].flat())materials.add(material);
      });
      if(model.userData.referenceFrames)details.push('Węzły bez siatki: '+model.userData.referenceFrames);
      else details.push('Siatki: '+meshes+' · Trójkąty: '+triangles);
      details.push('Tekstury na materiałach: '+applied+'/'+(applied+missing));
      if(missingNames.size)warnings.push('Brakujące lub nieczytelne tekstury: '+[...missingNames].join(', '));
      for(const [name,error] of textureErrors)if(missingNames.has(name))details.push('Odczyt tekstury '+name+': '+error);
      if(missingOverlays.size)warnings.push('Brakujące nakładki twarzy: '+[...missingOverlays].join(', '));
      for(const problem of model.userData.warnings??[])warnings.push('Odczyt modelu: '+problem);
      const alpha=new Set();
      for(const material of materials){
        const range=material.map?.userData.alphaRange;
        const label=material.userData.textureName||'materiał bez tekstury';
        const declared=material.transparent||material.alphaTest>0;
        if(range?.[0]<255||material.transparent){
          const mode=material.transparent?'mieszanie':material.alphaTest>0?'odcięcie':'nieprzezroczysty';
          alpha.add(label+' ['+(range?range.join('–'):'brak danych alfy')+', '+mode+']');
        }
        if(range?.[1]===0||material.alphaTest>0&&range?.[1]/255<material.alphaTest){
          warnings.push('Materiał może być całkowicie niewidoczny: '+label);
        }else if(range?.[0]<255&&!declared||range?.[0]>0&&range[1]<255&&!material.transparent){
          warnings.push('Przezroczystość do sprawdzenia: '+label);
        }
      }
      details.push('Przezroczystość: '+(alpha.size?[...alpha].join(', '):'bez wykrytej alfy'));
      if(bsp){
        const lighting=await attachLightMaps(model,item,signal);
        if(lighting.total)details.push('Mapy światła: '+lighting.applied+'/'+lighting.total);
        if(lighting.missing.size)warnings.push('Brakujące mapy światła: '+[...lighting.missing].join(', '));
        return;
      }
      const clips=matchingAnimations(item,context.data);
      if(clips.length&&!model.animationRig)warnings.push('Klipy ANM bez obsługiwanego szkieletu: '+clips.length);
      if(model.animationRig){
        const valid=[];
        let otherSkeleton=0;
        for(const clip of clips){
          signal.throwIfAborted();
          try{
            readHAnim(await read(clip,signal),model.animationRig.bones,clip.name);
            valid.push(clip);
          }catch(error){
            signal.throwIfAborted();
            if(error instanceof HAnimSkeletonMismatch)otherSkeleton++;
            else warnings.push('ANM '+clip.name+': '+error.message);
          }
        }
        details.push('Zgodne klipy ANM: '+valid.length+'/'+clips.length);
        if(otherSkeleton)details.push('Kandydaci ANM dla innych szkieletów: '+otherSkeleton);
        if(valid.length)details.push('Klipy: '+valid.map(file=>file.name).join(', '));
        else if(clips.length||expectsAnimation(item)){
          warnings.push(clips.length?'Brak klipów ANM zgodnych z modelem.':'Brak pasujących nazw plików ANM.');
        }
        if(actors.has(item.group)&&valid.length){
          const motions=['idle','walk','run','fly','hover'].filter(role=>animationCandidates(valid,role).length);
          details.push('Rozpoznane animacje ruchu: '+(motions.join(', ')||'brak'));
        }
      }else if(expectsAnimation(item)&&!clips.length)warnings.push('Brak szkieletu HAnim i pasujących klipów ANM.');
      const uv=findObjectUvFile(item.path,context.uvFiles);
      const needsUv=[...materials].some(material=>material.userData.uvAnimations?.length);
      if(uv&&needsUv){
        try{
          const dictionary=readUvDictionary(await read(uv,signal));
          const bound=bindUvAnimations(model,dictionary,item.name);
          if(bound)details.push('Animacja UVA: '+uv.name);
          else warnings.push('Nie udało się przypisać UVA do materiałów: '+uv.name);
        }catch(error){
          signal.throwIfAborted();
          warnings.push('UVA '+uv.name+': '+error.message);
        }
      }else if(needsUv){
        warnings.push('Materiał odwołuje się do animacji UVA, której nie znaleziono.');
      }
    }finally{release(model);}
  }

  async function inspectMap(item,context,signal,details,warnings){
    const config=readWorldConfig(await read(item,signal));
    details.push('Wersja GWP: '+config.version);
    const world=item.path.toLowerCase().split('/')[1];
    const list=await fields(world,signal);
    if(!list.length)throw new Error('Brak sektorów wfif dla tego świata.');
    const textures=new Set();
    let readFields=0,sectors=0,expected=0,placements=0;
    for(const field of list){
      signal.throwIfAborted();
      try{
        const id=Number(field.name.match(/\d+/)?.[0]);
        const parsed=readField(await read(field,signal),id,config,context.objects,context.effects);
        if(parsed.length)readFields++;
        sectors+=parsed.length;
        for(const sector of parsed){
          expected+=sector.objects+sector.dojoCount;
          placements+=sector.placements.length;
          if(sector.texture.toLowerCase()!=='ntl')textures.add(sector.texture);
          for(const layer of sector.layers)textures.add(layer.name);
        }
      }catch(error){
        signal.throwIfAborted();
        warnings.push(field.name+': '+error.message);
      }
    }
    if(!readFields)throw new Error('Odczytano konfigurację, ale żadne pole wfif nie zawiera rozpoznanego terenu.');
    if(readFields<list.length)warnings.push('Pola bez rozpoznanego terenu: '+(list.length-readFields));
    if(placements<expected)warnings.push('Brak dopasowania lub odczytu pozycji obiektów: '+(expected-placements));
    details.push('Pola z terenem: '+readFields+'/'+list.length+' · Sektory: '+sectors+' · Rozpoznane pozycje obiektów: '+placements+'/'+expected);
    const missing=[];
    for(const name of textures){
      signal.throwIfAborted();
      try{disposeTexture(await makeTexture(await texture(item,name,signal)));}
      catch(error){signal.throwIfAborted();missing.push(name);}
    }
    details.push('Tekstury terenu: '+(textures.size-missing.length)+'/'+textures.size);
    if(missing.length)warnings.push('Brakujące lub nieczytelne tekstury terenu: '+missing.join(', '));
  }

  async function inspect(item,context,signal,details,warnings){
    if(/\.eff#/i.test(item.path)){
      const result=await loadEffect(item,signal);
      try{
        details.push('Warstwy EFF: '+result.rendered+'/'+result.totalLayers);
        if(!result.totalLayers){
          warnings.push(result.sounds.length?'Efekt dźwiękowy EFF bez warstw graficznych.':'Zapis EFF bez warstw graficznych.');
          if(result.sounds.length)details.push('Dźwięki zapisane w EFF: '+result.sounds.join(', '));
          return;
        }
        if(result.unsupported)warnings.push('Warstwy nieobsługiwane: '+result.unsupported);
        if(result.partial)warnings.push('Warstwy uproszczone: '+result.partial);
        if(result.missing)warnings.push('Warstwy z brakami: '+result.missing);
        for(const issue of result.issues)warnings.push(issue);
        for(const [name,path] of result.substitutes)warnings.push('Brak modelu '+name+' · Podgląd zastępczy: '+path);
        if(!result.rendered)throw new Error('Nie udało się utworzyć żadnej warstwy podglądu EFF.');
      }finally{release(result.scene);}
    }else if(/\.gwp$/i.test(item.path)){
      try{
        await inspectMap(item,context,signal,details,warnings);
      }catch(error){
        signal.throwIfAborted();
        const bsp=matchingBsp(item,context.entries);
        if(!bsp)throw error;
        try{await inspectModel(bsp,context,signal,details,warnings);}
        catch(fallbackError){
          signal.throwIfAborted();
          throw new Error('GWP: '+error.message+' · BSP '+bsp.path+': '+fallbackError.message);
        }
        details.push('Mapa otwiera się przez BSP: '+bsp.path);
        warnings.push('Powód przejścia z GWP do BSP: '+error.message);
      }
    }else await inspectModel(item,context,signal,details,warnings);
  }

  function showReport(){
    const heading=report.stopped?'Test przerwany: {0} / {1}':'Sprawdzono: {0} / {1}';
    bindText($('test-status'),()=>[
      t(heading,number(report.done),number(report.total)),t('OK: {0}',number(report.ok)),
      t('Ostrzeżenia: {0}',number(report.warning)),t('Błędy: {0}',number(report.failed))
    ].join(' · '));
  }

  async function run(){
    if(running)return;
    const context=catalog(),entries=context.entries;
    if(!entries.length)return;
    context.objects=new Map(entries.filter(item=>item.group==='objects').map(item=>[stem(item.path),item]));
    context.effects=new Map(entries.filter(item=>/\.eff#/i.test(item.path)).map(item=>[item.name.toLowerCase(),item]));
    running=new AbortController();
    const {signal}=running;
    report={started:new Date(),root:context.root,total:entries.length,done:0,ok:0,warning:0,failed:0,stopped:false,lines:[]};
    progress.max=entries.length;
    progress.value=0;
    $('test-start').disabled=$('test-save').disabled=true;
    $('test-cancel').disabled=false;
    showReport();
    try{
      for(const item of entries){
        if(signal.aborted)break;
        $('test-current').textContent=item.path;
        const details=[],warnings=[];
        let errorMessage=null;
        try{await inspect(item,context,signal,details,warnings);}
        catch(error){errorMessage=error.message||String(error);}
        if(signal.aborted)break;
        let category='OK';
        if(errorMessage){category='BŁĄD';report.failed++;}
        else if(warnings.length){category='UWAGA';report.warning++;}
        else report.ok++;
        report.done++;
        report.lines.push('['+category+'] '+report.done+'/'+report.total+' '+clean(item.path));
        for(const line of details)report.lines.push('  '+clean(line));
        for(const line of new Set(warnings))report.lines.push('  ! '+clean(line));
        if(errorMessage)report.lines.push('  ! '+clean(errorMessage));
        progress.value=report.done;
        showReport();
      }
    }finally{
      report.stopped=signal.aborted;
      running=null;
      $('test-start').disabled=false;
      $('test-cancel').disabled=true;
      $('test-save').disabled=!report.done;
      $('test-current').textContent='';
      showReport();
      if(report.done)saveReport();
    }
  }

  $('test-assets').addEventListener('click',()=>dialog.showModal());
  $('test-start').addEventListener('click',()=>void run());
  $('test-cancel').addEventListener('click',()=>running?.abort());
  $('test-close').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>running?.abort());
  function saveReport(){
    if(!report?.done)return;
    const header=[document.title+' · test zasobów',report.started.toISOString(),'Katalog: '+clean(report.root),
      (report.stopped?'Przerwany':'Zakończony')+' · '+report.done+'/'+report.total,
      'OK: '+report.ok+' · Ostrzeżenia: '+report.warning+' · Błędy: '+report.failed,
      'Wynik dotyczy danych i właściwości materiałów. Wygląd sceny można sprawdzić w podglądzie.',
      'Pozycje obiektów na mapach GWP sprawdzono względem katalogu. Modele tych obiektów mają osobne wpisy.', ''];
    const data=new Blob(['\ufeff',header.join('\r\n'),'\r\n',report.lines.join('\r\n'),'\r\n'],{type:'text/plain;charset=utf-8'});
    downloadFile(data,'DBO_Viewer_test_'+report.started.toISOString().slice(0,19).replace(/:/g,'-')+'.txt');
  }
  $('test-save').addEventListener('click',saveReport);
  return {running:()=>Boolean(running)};
}
