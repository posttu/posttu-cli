import type { Command } from "commander";
import { resolveAuth } from "../config";
import { writeDryRun, writeOutput } from "../output";
import { parseJsonObjectInput } from "../parsers";
import { rawTransport, executeRawApiRequest } from "../raw-http";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

interface Options {
 data?: string;
 id?: string;
 scope?: string;
 idempotencyKey?: string;
 dryRun?: boolean;
}

export function registerBroadcastCommands(program:Command,runtime:CliRuntime):void{
 const group=program.command("broadcasts").description("Create and manage broadcasts with explicit audiences");
 for(const name of ["create","list","progress","cancel","edit","resume","retry-failed"]){
  const method=name==="progress"||name==="list"?"GET":"POST";
  const path="/api/v1/broadcasts"+(name==="create"?"":"/"+name);
  const command=group.command(name).description(method+" "+path).option("--dry-run","Preview locally");
  if(name==="list")command.option("--data <json>","List filters as JSON or @file");
  if(name==="create"||name==="edit")command.requiredOption("--data <json>","Content as JSON or @file");
  if(name!=="create"&&name!=="list")command.requiredOption("--scope <scope>","single or campaign").requiredOption("--id <id>","Posttu job or campaign ID");
  if(method==="POST")command.option("--idempotency-key <key>","Use a unique key per intended write");
  command.action(async(opts:Options,cmd:Command)=>{
   const globals=readGlobals(cmd);
   const auth=resolveAuth(runtime,globals);
   const data=opts.data?parseJsonObjectInput(opts.data,runtime.cwd,"--data"):{};
   if(opts.scope!==undefined){
    if(!["single","campaign"].includes(opts.scope)||"scope" in data||"id" in data)
     throw new CliError("Use --scope single or campaign and --id outside --data.",EXIT_CODES.USAGE,"INVALID_TARGET");
    data.scope=opts.scope;
    data.id=opts.id;
   }
   const payload=method==="GET"?{query:Object.fromEntries(Object.entries(data).map(([k,v])=>[k,String(v)]))}:{body:data};
   const headers=opts.idempotencyKey?{"Idempotency-Key":opts.idempotencyKey}:undefined;
   if(opts.dryRun)return writeDryRun(runtime,globals,{dryRun:true,baseUrl:auth.baseUrl,method,path,...payload,headers});
   const response=await executeRawApiRequest({auth,method,path,...payload,headers,timeoutMs:globals.timeout??30000,...rawTransport(runtime, globals)});
   writeOutput(runtime,globals,response);
  });
 }
}
