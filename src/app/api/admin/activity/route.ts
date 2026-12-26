import { isLive } from "@/lib/admin";
import { canQueuePrint,type AdminActivitySnapshot,type AdminPrinterState } from "@/lib/admin-activity";
import { adminIdentity,check,failure,json,RequestError,serviceDb } from "@/lib/server";

export async function GET() {
  try {
    const actor=await adminIdentity();
    if(!actor) throw new RequestError("Sign in again to check admin activity.",401);
    const db=serviceDb();
    const [pending,printerRows,agentRows]=await Promise.all([
      db.from("orders").select("id,reference,amount,page_count,printer_id,payments(status)",{count:"exact"}).eq("shop_id",actor.shopId)
        .in("status",["submitted","awaiting_approval"]).order("created_at").order("id").limit(25),
      db.from("printers").select("id,name,enabled,online,agent_id,connection_state,last_seen_at").eq("shop_id",actor.shopId),
      db.from("print_agents").select("id,name,enabled,last_seen_at,discovered_usb").eq("shop_id",actor.shopId),
    ]);
    check(pending.error);check(printerRows.error);check(agentRows.error);
    const agents=agentRows.data??[];
    const onlineAgents=agents.filter(agent=>agent.enabled&&isLive(agent.last_seen_at));
    const printers=(printerRows.data??[]).map(printer=>{
      const state:AdminPrinterState=!printer.enabled?"disabled":!printer.agent_id?"unassigned":
        !onlineAgents.some(agent=>agent.id===printer.agent_id)||!isLive(printer.last_seen_at)?"agent_offline":
        printer.connection_state??(printer.online?"ready":"unavailable");
      return {id:printer.id,name:printer.name,state};
    });
    const snapshot:AdminActivitySnapshot={
      orders:(pending.data??[]).map(({payments,...order})=>{
        const related=payments as unknown as {status:string}|{status:string}[]|null;
        const payment=Array.isArray(related)?related[0]:related;
        return {...order,can_print:canQueuePrint(payment?.status)};
      }),pendingCount:pending.count??0,printers,
      detected:actor.role==="owner"?onlineAgents.flatMap(agent=>agent.discovered_usb.map(
        (device:{queue:string;model:string})=>({...device,agentId:agent.id,agentName:agent.name}),
      )):[],
    };
    return json(snapshot);
  } catch(error){return failure(error);}
}
