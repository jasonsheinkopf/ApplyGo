#!/usr/bin/env node
// Operator ApplyGo MCP CLI over the private session config written by connect.mjs.
//   node scripts/operator/mcp.mjs list                      tool names and one-line descriptions
//   node scripts/operator/mcp.mjs schema <tool>             one tool's input schema
//   node scripts/operator/mcp.mjs call <tool> '<json args>' one call; prints the JSON result
// Tokens refresh automatically (file-locked, rotation-safe) and are never printed.
import process from 'node:process';
import {McpClient} from './sweep-runner.mjs';
import {configPath} from './session.mjs';

export function operatorClient(argv=process.argv,env=process.env){return new McpClient(configPath(argv,env));}

async function main(argv){
 const [cmd,name,args]=argv.filter((x,i,a)=>x!=='--config'&&a[i-1]!=='--config');
 const client=operatorClient(argv);
 if(cmd==='list'){for(const t of await client.listTools())console.log(`${t.name} :: ${String(t.description||'').slice(0,160)}`);return;}
 if(cmd==='schema'){const t=(await client.listTools()).find(x=>x.name===name);if(!t)throw new Error(`unknown_tool ${name}`);console.log(JSON.stringify(t,null,1));return;}
 if(cmd==='call'){console.log(JSON.stringify(await client.call(name,JSON.parse(args||'{}')),null,1));return;}
 throw new Error('usage: mcp.mjs list|schema <tool>|call <tool> <json>');
}
if(import.meta.url===`file://${process.argv[1]}`)main(process.argv.slice(2)).catch(e=>{console.error(`STOP: ${e.code||''} ${e.message}`.trim());process.exitCode=1;});
