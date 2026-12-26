import { createHash } from "node:crypto";
import { z } from "zod";
import { body,buckets,check,failure,json,rate,RequestError,serviceDb,signFile } from "@/lib/server";
import { capabilities } from "@/lib/spec";

const report=z.object({printers:z.array(z.object({
  queue:z.string().regex(/^[A-Za-z0-9_.-]{1,127}$/),online:z.boolean(),capabilities:capabilities.nullable(),
})).max(40)});
const event=z.object({job:z.uuid(),lease:z.uuid(),event:z.enum(["dispatch","spooled","observe","complete","fail"]),
  cupsId:z.number().int().min(1).max(2147483647).nullish(),error:z.string().max(400).optional()});

export async function POST(request:Request,{params}:{params:Promise<{action:string}>}) {
  try {
    const token=request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if(!token) throw new RequestError("Agent authentication required.",401);
    await rate("agent-inbound",2400,600);
    const db=serviceDb();
    const {data:agent,error}=await db.from("print_agents").select("id,shop_id").eq("enabled",true)
      .eq("token_hash",createHash("sha256").update(token).digest("hex")).maybeSingle();
    check(error);
    if(!agent) throw new RequestError("Agent authentication required.",401);
    await rate("agent-token",600,600,agent.id);
    const {action}=await params;
    const input=await body(request);
    if(action==="heartbeat") {
      const {printers}=report.parse(input);
      const seen=new Date().toISOString();
      const heartbeat=await db.from("print_agents").update({last_seen_at:seen}).eq("id",agent.id).eq("enabled",true);
      check(heartbeat.error);
      const {data:assigned,error}=await db.from("printers").select("id,queue_name").eq("agent_id",agent.id);
      check(error);
      for(const printer of assigned ?? []) {
        const state=printers.find(item=>item.queue===printer.queue_name);
        const next={online:state?.online ?? false,last_seen_at:seen,...(state?.capabilities?{capabilities:state.capabilities}:{})};
        const updated=await db.from("printers").update(next).eq("id",printer.id).eq("agent_id",agent.id).eq("queue_name",printer.queue_name);
        check(updated.error);
      }
      return json({ok:true,queues:(assigned ?? []).map(printer=>printer.queue_name)});
    }
    if(action==="claim") {
      const {data,error}=await db.rpc("qp_agent_claim",{p_agent:agent.id});
      check(error);
      if(!data) return json({job:null});
      const files=await Promise.all((data.files as {path:string;mime:string;pages:number[]}[]).map(async file=>({
        mime:file.mime,pages:file.pages,url:await signFile(buckets.document,file.path),
      })));
      return json({job:{...data,files}});
    }
    if(action==="event") {
      const value=event.parse(input);
      const {error}=await db.rpc("qp_agent_event",{p_agent:agent.id,p_job:value.job,p_lease:value.lease,
        p_event:value.event,p_cups:value.cupsId ?? null,p_error:value.error ?? ""});
      check(error);
      return json({ok:true});
    }
    throw new RequestError("Unknown agent action.",404);
  } catch(error) { return failure(error); }
}
