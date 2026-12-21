'use strict';

// Compose with the existing native login routes after the other return-link
// installers. Keep their advertising request and campaign-help destinations.
function install(source){
  const helper='require("./workflow/workspace-login")';
  function replaceOnce(before,after){
    if(source.split(before).length!==2)throw Error('Missing or ambiguous native login anchor: '+before.slice(0,70));
    source=source.replace(before,()=>after);
  }
  const get='app.get("/org-login", (req, res) => {';
  const post='app.post("/org-login", async (req, res) => {';
  for(const [route,input,indent] of [[get,'query','  '],[post,'body','']]){
    replaceOnce(route,route+'\n  const workspaceReturn='+helper+'.destination(req.'+input+'.return_to,req.'+input+'.organization_id);');
    // The native check still selects its existing return URL on a match.
    const end='\n'+indent+'    ? requestedReturnTo\n'+indent+'    : "";';
    replaceOnce(end,end.replace(': "";',': workspaceReturn;'));
  }
  const button='Login to Organization Portal</button>\n      </form>';
  replaceOnce(button,button+'\n      <p><a href="${escapeHtml('+helper+'.adminLogin(workspaceReturn))}">Platform administrator sign-in</a></p>');
  const form='<form method="POST" action="/login">';
  replaceOnce(form,form+'\n        <input type="hidden" name="return_to" value="${escapeHtml('+helper+'.destination(req.query.return_to))}">');
  const next='const afterLoginReturn = String(req.session.afterLoginReturn || "").trim();';
  replaceOnce(next,'const workspaceReturn='+helper+'.destination(req.body.return_to);\nif(workspaceReturn && ["admin","super_admin"].includes(req.session.user.role)) return res.redirect(303,workspaceReturn);\n'+next);
  const first=source.indexOf(post),last=source.indexOf('const user = selectedUser;',first);
  if(last<first)throw Error('Organization login selection boundary changed.');
  const retry='${escapeHtml('+helper+'.retryLogin(req.body.organization_id,workspaceReturn))}';
  const errors=source.slice(first,last).replaceAll('href="/org-login"','href="'+retry+'"').replace('Back to Organization Login</a>', 'Back to Organization Login</a> · <a href="${escapeHtml('+helper+'.adminLogin(workspaceReturn))}">Platform administrator sign-in</a>');
  return source.slice(0,first)+errors+source.slice(last);
}
module.exports={install};
