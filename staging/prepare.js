'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {parse} = require('acorn');
const vm = require('node:vm');

function prepare(root) {
  let source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const cache = new Map();
  const serverPath = path.join(root,'server.js');
  // Legacy installers sometimes patch server.js on import. Restrict those source-only
  // transformations to an in-memory file; never run their CLI/database entrypoints.
  const virtualFs = {
    readFileSync(file, encoding) {
      const target=path.resolve(String(file));
      if (target===serverPath) return encoding?source:Buffer.from(source);
      if (!target.startsWith(root+path.sep)) throw Error('Installer read outside source.');
      return fs.readFileSync(target,encoding);
    },
    writeFileSync(file, content) {
      if(path.resolve(String(file))!==serverPath)throw Error('Installer write outside composed source.');
      source=String(content);
    }
  };
  function load(name,parent=serverPath) {
    if (['fs','node:fs'].includes(name)) return virtualFs;
    if (['path','node:path','crypto','node:crypto'].includes(name)) return require(name);
    if (!name.startsWith('.')) throw Error('Unreviewed installer dependency: '+name);
    let file=path.resolve(path.dirname(parent),name);if(!path.extname(file))file+='.js';
    if(!file.startsWith(root+path.sep))throw Error('Installer outside source.');
    if(cache.has(file))return cache.get(file).exports;
    const mod={exports:{}};cache.set(file,mod);
    const localRequire=dependency=>load(dependency,file);localRequire.main={};
    vm.runInNewContext(fs.readFileSync(file,'utf8'),{
      require:localRequire,module:mod,exports:mod.exports,__dirname:path.dirname(file),__filename:file,
      process:{env:{VIVID_SERVER_FILE:serverPath},argv:[]},Buffer,
      console:{log(){},warn(){},error(){}}
    },{filename:file,timeout:10000});
    return mod.exports;
  }
  const start = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts.start;
  const installers = [...start.matchAll(/node (install-[a-z0-9-]+\.js)/g)].map(m => m[1])
    .filter(n => !/(hfhs|rubber-world|ccps)/.test(n));
  const applied = [];
  for (const name of installers) {
    const installer = load('./'+name);
    if (typeof installer.install === 'function') source = installer.install(source);
    applied.push(name);
  }
  source = require('../workflow/native-onboarding').install(source);
  source = require('../enterprise/report-exports').install(source);
  const ast = parse(source, {ecmaVersion:'latest'});
  const init = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'initDb');
  if (!init) throw Error('Native schema initializer missing.');
  const statements = [];
  function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'CallExpression' && n.callee.name === 'q') {
      const arg = n.arguments[0];
      const sql = arg?.type === 'TemplateLiteral' && arg.expressions.length === 0 ? arg.quasis[0].value.cooked : arg?.value;
      if (typeof sql === 'string' && /^\s*(CREATE\s+(TABLE|INDEX|UNIQUE INDEX)|ALTER TABLE)\b/i.test(sql)) statements.push(sql);
    }
    for (const value of Object.values(n)) if (Array.isArray(value)) value.forEach(walk); else if (value && typeof value === 'object') walk(value);
  }
  walk(init);
  const listeners = ast.body.filter(n => n.type === 'ExpressionStatement' && n.expression.type === 'CallExpression' &&
    n.expression.callee.type === 'MemberExpression' && n.expression.callee.object.name === 'app' && n.expression.callee.property.name === 'listen');
  if (listeners.length !== 1) throw Error('Native listener boundary changed.');
  const listener = listeners[0];
  // The staging launcher owns readiness and lifecycle. The native renewal timer is not started.
  source = source.slice(0, listener.start) + source.slice(listener.end);
  const anchor = 'const app = express();';
  if (source.split(anchor).length !== 2) throw Error('Native app boundary changed.');
  source = source.replace(anchor, anchor + '\nrequire("./staging/guard").middleware(app);');
  const workflowAnchor = 'require("./responsibility-routes").register(app,{q,organizationNav});';
  if(source.split(workflowAnchor).length!==2)throw Error('Workflow mount boundary changed.');
  source=source.replace(workflowAnchor,'require("./workflow/routes").mount(app,{q,pool,providers:require("./staging/discovery-provider").create(q)});\n'+workflowAnchor);
  source=require('../enterprise/install').install(source);
  source += '\nmodule.exports = {app,pool,q,hashPassword};\n';
  return {source, statements, applied, schemaHash:createHash('sha256').update(statements.join('\n')).digest('hex')};
}

async function initialize(client, statements) {
  let pending = statements.map((sql, index) => ({sql,index}));
  while (pending.length) {
    const next = [];
    for (const item of pending) {
      await client.query('SAVEPOINT staging_ddl');
      try { await client.query(item.sql); }
      catch (e) {
        await client.query('ROLLBACK TO SAVEPOINT staging_ddl');
        if (e.code !== '42710') next.push({...item, code:e.code});
      }
      await client.query('RELEASE SAVEPOINT staging_ddl');
    }
    if (next.length === pending.length) throw Error('Unresolved native schema statements: ' + JSON.stringify(next.map(({index,code}) => ({index,code}))));
    pending = next;
  }
}

module.exports = {prepare, initialize};
