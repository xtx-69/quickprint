import "server-only";
import { createClient, type PostgrestError } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
import { createHmac } from "node:crypto";
import { NextResponse } from "next/server";
import type { Storefront } from "./spec";

export function env(name:string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}
export function serviceDb() {
  return createClient(env("NEXT_PUBLIC_SUPABASE_URL"),env("SUPABASE_SERVICE_ROLE_KEY"),{
    auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false},
  });
}
export async function authClient() {
  const cookieStore=await cookies();
  return createServerClient(env("NEXT_PUBLIC_SUPABASE_URL"),env("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),{
    cookies:{getAll:()=>cookieStore.getAll(),setAll(items){
      try { for (const {name,value,options} of items) cookieStore.set(name,value,options); }
      catch { /* The proxy refreshes cookies for read-only Server Components. */ }
    }},
  });
}
export async function shopRow() {
  const {data,error}=await serviceDb().from("shops").select("*")
    .eq("slug",process.env.QUICKPRINT_SHOP_SLUG || "quickprint").single();
  if (error) throw error;
  return data;
}
export async function storefront():Promise<Storefront> {
  const fallback:Storefront={name:"QuickPrint",location:"",printers:[],rules:[],urgentFee:null,minimum:0,serviceFee:0,cash:false,upi:false,available:false};
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return fallback;
  try {
    const shop = await shopRow();
    const db=serviceDb();
    const [printers,rules]=await Promise.all([
      db.from("printers").select("id,name,is_default,services,capabilities,online,last_seen_at,print_agents(enabled,last_seen_at)").eq("shop_id",shop.id).eq("enabled",true).order("is_default",{ascending:false}).order("name"),
      db.from("pricing_rules").select("id,printer_id,service,paper,ink,sides,price,enabled").eq("shop_id",shop.id),
    ]);
    if (printers.error || rules.error) throw printers.error ?? rules.error;
    const cutoff=Date.now()-60000;
    const devices=printers.data.map(({print_agents,last_seen_at:seen,online,...printer})=>{
      const agent=print_agents as unknown as {enabled:boolean;last_seen_at:string|null}|null;
      return {...printer,online:!!(online&&seen&&Date.parse(seen)>cutoff&&agent?.enabled&&
        agent.last_seen_at&&Date.parse(agent.last_seen_at)>cutoff)};
    });
    return {name:shop.name,location:shop.location,printers:devices,rules:rules.data,
      urgentFee:shop.urgent_fee,minimum:shop.minimum,serviceFee:shop.service_fee,cash:shop.cash_enabled,upi:shop.upi_enabled,available:true};
  } catch { return fallback; }
}
export async function adminIdentity() {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const {data:{user}}=await (await authClient()).auth.getUser();
  if (!user) return null;
  const shop=await shopRow();
  const {data,error}=await serviceDb().from("admins").select("id,shop_id,role")
    .eq("shop_id",shop.id).eq("user_id",user.id).maybeSingle();
  if (error) throw error;
  return data ? {id:data.id as string,shopId:data.shop_id as string,role:data.role as "owner"|"operator"} : null;
}
export class RequestError extends Error {
  constructor(message:string,public status=400) { super(message); }
}
export function check(error:PostgrestError|null) {
  if (!error) return;
  if(error.code==="P0001") throw new RequestError(error.message);
  if(error.code==="23505") throw new RequestError("That record already exists.",409);
  console.error("QuickPrint database error",error.code);
  throw new Error("Database operation failed");
}
export async function rate(scope:string,max:number,seconds:number,subject?:string) {
  const heads=await headers();
  const network=process.env.VERCEL ? heads.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() : "local";
  const key=createHmac("sha256",env("QUICKPRINT_RATE_SECRET")).update(`${scope}|${subject ?? network ?? "shared"}`).digest("hex");
  const {data,error}=await serviceDb().rpc("qp_rate",{p_key:key,p_max:max,p_seconds:seconds});
  check(error);
  if(!data) throw new RequestError("Too many requests. Please try again in a moment.",429);
}
export async function body(request:Request,limit=32768) {
  const type=request.headers.get("content-type")?.split(";")[0];
  if(type!=="application/json") throw new RequestError("Expected JSON input.",415);
  if(Number(request.headers.get("content-length"))>limit) throw new RequestError("The request is too large.",413);
  const reader=request.body?.getReader();
  if(!reader) throw new RequestError("The request body is missing.");
  let total=0;
  const chunks:Uint8Array[]=[];
  while (true) {
    const {done,value}=await reader.read();
    if(done) break;
    total+=value.byteLength;
    if(total>limit){ await reader.cancel(); throw new RequestError("The request is too large.",413); }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; }
  catch { throw new RequestError("Invalid JSON."); }
}
export function json(data:unknown,status=200) {
  return NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
}
export function failure(error:unknown) {
  if(error instanceof RequestError) return json({error:error.message},error.status);
  if(error instanceof Error && error.name==="ZodError") return json({error:"Check the information you entered and try again."},400);
  console.error("QuickPrint request failed",error instanceof Error ? error.name : "database");
  return json({error:"Service is temporarily unavailable. Try again shortly."},503);
}
export const buckets={document:"print-documents",proof:"payment-proofs",qr:"shop-assets"};
export async function signFile(bucket:string,path:string,download?:string) {
  const {data,error}=await serviceDb().storage.from(bucket).createSignedUrl(path,90,{download});
  if(error) throw new RequestError("This file is unavailable.",404);
  return data.signedUrl;
}
