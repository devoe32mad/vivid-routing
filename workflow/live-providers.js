'use strict';
// Existing Apollo and OpenAI transports are deliberately opt-in at the native
// deployment boundary. No network call occurs on startup or page rendering.
const {apollo,openai}=require('./discovery-providers');
function create(env=process.env,{fetcher=globalThis.fetch}={}){
 const mode=String(env.VIVID_SPONSOR_DISCOVERY_MODE||'').trim();
 if(!mode||mode==='disabled')return {};
 if(mode!=='live-v1')throw Error('Unknown sponsor discovery mode.');
 if(env.VIVID_NATIVE_WORKFLOW!=='production-v1'||env.NODE_ENV!=='production'||
    ['VIVID_STAGING','STAGING_QA_PASSWORD','STAGING_ACCESS_SECRET','INVITATION_TEST_MODE'].some(k=>env[k]))throw Error('Live sponsor discovery requires a separately approved native deployment.');
 const apolloKey=String(env.APOLLO_API_KEY||'').trim(),openAIKey=String(env.OPENAI_API_KEY||'').trim();
 if(!apolloKey||!openAIKey)throw Error('Live sponsor discovery is missing an approved provider configuration.');
 const model=String(env.VIVID_SPONSOR_DRAFT_MODEL||'gpt-4o-mini').trim();
 if(!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(model))throw Error('Invalid sponsor draft model configuration.');
 return {companies:apollo({key:apolloKey,fetcher}),drafts:openai({key:openAIKey,model,fetcher})};
}
module.exports={create};
