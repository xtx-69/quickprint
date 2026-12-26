import "server-only";
import { redirect } from "next/navigation";
import { adminIdentity,check,serviceDb } from "@/lib/server";
import type { Options, Quote, Rule, Printer, PrinterState } from "@/lib/spec";

export const ORDER_STATES=["submitted","awaiting_approval","approved","printing","ready_for_collection","completed","rejected","cancelled"];
export type Order = { id:string; reference:string; status:string; amount:number; page_count:number; created_at:string; printer_id:string;
  options:Options; pricing_snapshot:Quote };
export type Job = {id:string; order_id:string; status:string; attempt:number; error:string|null; retry_safe:boolean; dispatch_started_at:string|null;
  cups_id:number|null; created_at:string; updated_at:string; printers?:{name:string};orders?:{reference:string}};
export type PaymentRow = {id:string; method:string; status:string; reference:string|null; proof_path:string|null; order_id:string; created_at:string;
  orders?:{reference:string; amount:number}; payment_transactions?:{id:string;status:string; note:string; actor_id:string|null; created_at:string}[]};
export type AdminPrinter = Printer & {agent_id:string|null;model:string;queue_name:string;connection:string;enabled:boolean;online:boolean;last_seen_at:string|null;connection_state:PrinterState|null};
export type Agent = {id:string; name:string; enabled:boolean; last_seen_at:string|null};
export type Shop = { name:string; location:string; upi_enabled:boolean; cash_enabled:boolean; upi_vpa:string|null; upi_name:string|null;
  upi_qr_path:string|null; minimum:number; service_fee:number; urgent_fee:number|null };
export type Audit = { id:string; action:string; actor_id:string|null; entity_id:string|null; details:Record<string,unknown>; created_at:string };
export type Report = {total:number; states:Record<string,number>; daily:{day:string;count:number}[]; revenue:number;upi:number;cash:number;connected:number;failed:number};
export type ScopedRule = Rule;
export const indiaDate=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"});
export const dateTime=new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"short"});
export const isLive=(date:string|null)=>!!date && Date.now()-new Date(date).getTime()<60000;
export function dateInput(value:unknown) {
  if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const parsed=new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime())&&parsed.toISOString().startsWith(value)?value:"";
}
export function dateStart(value:string) {return new Date(`${value}T00:00:00+05:30`).toISOString();}
export function dateEnd(value:string) {return new Date(Date.parse(dateStart(value))+86400000).toISOString();}
export async function requireAdmin() {
  const admin=await adminIdentity();
  if(!admin) redirect("/admin/login");
  return admin;
}
export async function report(shopId:string,from:string,to:string) {
  const {data,error}=await serviceDb().rpc("qp_report",{p_shop:shopId,p_from:from,p_to:to});
  check(error); return data as Report;
}
export async function shopPrinters(shopId:string) {
  const {data,error}=await serviceDb().from("printers").select("*").eq("shop_id",shopId).order("is_default",{ascending:false}).order("name");
  check(error); return data as AdminPrinter[];
}

export const daysAgo = (days:number) => indiaDate.format(new Date(Date.now()-days*86400000));
export const staleJob = (updatedAt:string) => Date.now()-new Date(updatedAt).getTime()>120000;
