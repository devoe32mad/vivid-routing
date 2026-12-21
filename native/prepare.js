'use strict';
const {parse}=require('acorn'),{createHash}=require('node:crypto');
const {composer}=require('./source-installers');

// Reviewed source-only order from the native start command. Explicitly omits
// seed, polish-data, diagnose, responsibility.migrate and CCPS data installers.
// Existing customer/demo presentation and report scopes are retained in place.
const INSTALLERS=Object.freeze([
 'install-public-marketplace-redirect.js','install-ai-insights-performance.js','install-performance-center.js',
 'install-vivid-intelligence.js','install-ai-readiness.js','install-marketplace-campaign-builder.js',
 'install-sponsorship-performance-plans.js','install-google-ads-observation.js','install-marketing-command-center.js',
 'install-google-ads-readonly.js','install-google-analytics.js','install-google-search-console.js',
 'install-youtube-analytics.js','install-meta-ads.js','install-linkedin-ads.js','install-tiktok-ads.js',
 'install-reddit-ads.js','install-pinterest-ads.js','install-campaign-calendar.js','install-org-user-context.js',
 'install-advertising-request-email-login-fallback.js','install-password-reset-fix.js','install-sponsorship-post-login-return.js',
 'install-evaluation-presentation.js','install-square-sandbox.js','install-assignment-edit.js','install-qr-edit.js',
 'install-website-page-tracking.js','install-private-ai-preview.js','install-pool-error-handler.js',
 // The legacy optional HFHS visual installer already skips this server because
 // it has no use-strict anchor. Do not introduce a new presentation change here.
 'install-reporting-date-defaults.js','install-hfhs-card-route.js',
 'hfhs-demo-setup-scope.js','install-hfhs-report-scope.js','install-org-active-advertising.js',
 'install-contract-advertiser-links.js',['install-hfhs-card-route.js','installPipeline'],
 'renewal-exports.js','placement-performance.js','sponsorship-operations.js',
 'install-rubber-world-demo.js','install-responsibility.js','install-performance-evidence-consistency.js'
]);
function prepare(root){
 const c=composer(root);
 for(const entry of INSTALLERS){const [name,method]=Array.isArray(entry)?entry:[entry];c.apply(name,method);}
 let source=require('../workflow/native-onboarding').install(c.source);
 const anchor='require("./responsibility-routes").register(app,{q,organizationNav});';
 if(source.split(anchor).length!==2)throw Error('Workflow mount boundary changed.');
 source=source.replace(anchor,'require("./workflow/routes").mount(app,{q,pool});\n'+anchor);
 // Keep native app.listen and its scheduled renewal startup/hourly checks intact.
 // Production has no staging guard, test-account route, fixture loader or provider.
 source=require('../enterprise/install-overview').install(source);
 source=require('../enterprise/install-discovery').install(source);
 source=require('../enterprise/advertiser-types').install(source);
 source=require('./install-workspace-login').install(source);
 source=require('./install-sponsor-journey').install(source);
 const parsedBody='app.use(express.json());';
 if(source.split(parsedBody).length!==2)throw Error('Portal theme middleware mount changed.');
 source=source.replace(parsedBody,parsedBody+'\napp.use(require("./enterprise/theme").middleware);');
 const ast=parse(source,{ecmaVersion:'latest'});
 const listeners=ast.body.filter(n=>n.type==='ExpressionStatement'&&n.expression.type==='CallExpression'&&n.expression.callee.type==='MemberExpression'&&n.expression.callee.object.name==='app'&&n.expression.callee.property.name==='listen');
 if(listeners.length!==1)throw Error('Native listener boundary changed.');
 const at=listeners[0].start;
 source=source.slice(0,at)+'app.get("/_workflow/health", async (_req,res)=>{try{await q("SELECT 1");res.json({ready:true});}catch{res.status(503).json({ready:false});}});\n'+source.slice(at);
 if(/require\(["']\.\/staging\//.test(source))throw Error('Staging runtime cannot be deployed.');
 return {source,applied:INSTALLERS.map(x=>Array.isArray(x)?x.join(':'):x),sourceHash:createHash('sha256').update(source).digest('hex')};
}
module.exports={prepare,INSTALLERS};
