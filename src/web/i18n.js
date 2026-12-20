import {english} from './locale-en.js';

let language='pl';
const bindings=new WeakMap();

export function t(message,...args) {
  const translation=language==='en'&&Object.hasOwn(english,message)?english[message]:message;
  return args.length?translation.replace(/\{(\d+)\}/g,(_,index)=>String(args[index])):translation;
}

export function number(value) {
  return value.toLocaleString(language);
}

export function importWarning(line) {
  const match=line.match(/^(.*?\.pak): (.*)$/i);
  if(!match)return t(line);
  const [,pack,detail]=match;
  const missing=detail.match(/^pominięto (\d+) zasobów\. Brak plików danych o numerach (.*)$/);
  return pack+': '+(missing?t('pominięto {0} zasobów. Brak plików danych o numerach {1}',missing[1],missing[2]):t(detail));
}

function render(element,attribute,read) {
  const value=read();
  if(attribute==='textContent'){
    if(element.textContent!==value)element.textContent=value;
  }else if(element.getAttribute(attribute)!==value)element.setAttribute(attribute,value);
}

export function bindLabel(element,attribute,message,...args) {
  let labels=bindings.get(element);
  if(!labels){
    labels=new Map();
    bindings.set(element,labels);
    element.dataset.localized='';
  }
  const read=typeof message==='function'?message:()=>t(message,...args);
  labels.set(attribute,read);
  render(element,attribute,read);
}

export function bindText(element,message,...args) {
  bindLabel(element,'textContent',message,...args);
}

export function setLanguage(next) {
  language=next==='en'?'en':'pl';
  document.documentElement.lang=language;
  document.getElementById('language').value=language;
  for(const element of document.querySelectorAll('[data-localized]')){
    for(const [attribute,read] of bindings.get(element))render(element,attribute,read);
  }
}

export function initLanguage(next) {
  for(const element of document.querySelectorAll('[data-i18n]')){
    bindText(element,element.textContent);
  }
  for(const attribute of ['aria-label','placeholder','title']){
    for(const element of document.querySelectorAll('['+attribute+']')){
      bindLabel(element,attribute,element.getAttribute(attribute));
    }
  }
  setLanguage(next);
}
