'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');

// Execute only source transforms, never the legacy CLI/database entrypoints.
// Reads stay in the checkout; the only writable file is an in-memory server.js.
function composer(root){
 root=path.resolve(root);
 const serverPath=path.join(root,'server.js'),cache=new Map();
 let source=fs.readFileSync(serverPath,'utf8');
 const virtualFs={
  readFileSync(file,encoding){const target=path.resolve(String(file));if(target===serverPath)return encoding?source:Buffer.from(source);if(!target.startsWith(root+path.sep))throw Error('Installer read outside source.');return fs.readFileSync(target,encoding);},
  writeFileSync(file,content){if(path.resolve(String(file))!==serverPath)throw Error('Installer write outside composed source.');source=String(content);}
 };
 function load(name,parent=serverPath){
  if(['fs','node:fs'].includes(name))return virtualFs;
  if(['path','node:path','crypto','node:crypto','node:async_hooks'].includes(name))return require(name);
  if(!name.startsWith('.'))throw Error('Unreviewed installer dependency: '+name);
  let file=path.resolve(path.dirname(parent),name);if(!path.extname(file))file+='.js';
  if(!file.startsWith(root+path.sep))throw Error('Installer outside source.');
  if(cache.has(file))return cache.get(file).exports;
  const mod={exports:{}};cache.set(file,mod);
  if(path.extname(file)==='.json'){mod.exports=JSON.parse(fs.readFileSync(file,'utf8'));return mod.exports;}
  const localRequire=dependency=>load(dependency,file);localRequire.main={};
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{
   require:localRequire,module:mod,exports:mod.exports,__dirname:path.dirname(file),__filename:file,
   process:{env:{VIVID_SERVER_FILE:serverPath},argv:[]},Buffer,console:{log(){},warn(){},error(){}}
  },{filename:file,timeout:10000});
  return mod.exports;
 }
 return {apply(name,method='install'){const installer=load('./'+name);if(typeof installer[method]==='function')source=installer[method](source);else if(method!=='install')throw Error('Installer method missing.');if(typeof source!=='string')throw Error('Invalid composed source.');},get source(){return source;}};
}
module.exports={composer};
