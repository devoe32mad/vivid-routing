'use strict';
// Use the exact production composition for HTTP acceptance checks; the test
// owns only the listener and timers. Schema/data remain disposable fixtures.
module.exports=function runtimeSource(staging,root,useProduction=false){
 if(!useProduction&&process.env.NATIVE_TEST_COMPOSITION!=='production')return staging.source;
 let source=require('../../native/prepare').prepare(root).source;
 const ast=require('acorn').parse(source,{ecmaVersion:'latest'});
 const n=ast.body.find(n=>n.type==='ExpressionStatement'&&n.expression.type==='CallExpression'&&n.expression.callee.type==='MemberExpression'&&n.expression.callee.object.name==='app'&&n.expression.callee.property.name==='listen');
 if(!n)throw Error('Native listener missing.');
 return source.slice(0,n.start)+source.slice(n.end)+'\nmodule.exports={app,pool,q,hashPassword};\n';
};
