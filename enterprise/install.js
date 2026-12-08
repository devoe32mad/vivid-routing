'use strict';
const {parse} = require('acorn');
function install(source) {
  const marker = '// ENTERPRISE_SHARED_PORTAL_V1';
  if (source.includes(marker)) return source;
  const ast = parse(source, {ecmaVersion:'latest'});
  const nav = ast.body.filter(n=>n.type==='FunctionDeclaration'&&n.id.name==='organizationNav');
  if (nav.length!==1) throw Error('Enterprise navigation function boundary changed.');
  const at=nav[0].body.start+1;
  source=source.slice(0,at)+`\n${marker}
  const enterpriseNavigation = require('./enterprise/portal').nativeNavigation();
  if (enterpriseNavigation !== null) return enterpriseNavigation;
`+source.slice(at);
  const anchor='require("./workflow/routes").mount(app,{q,pool';
  if(source.split(anchor).length!==2)throw Error('Enterprise request context boundary changed.');
  return source.replace(anchor,'require("./enterprise/portal").mount(app,{q});\n'+anchor);
}
module.exports={install};
