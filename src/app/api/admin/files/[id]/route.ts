import { NextResponse } from "next/server";
import { z } from "zod";
import { adminIdentity,buckets,check,failure,RequestError,serviceDb,signFile } from "@/lib/server";
export async function GET(request:Request,{params}:{params:Promise<{id:string}>}) {
  try {
    const actor=await adminIdentity();
    if(!actor) throw new RequestError("Admin sign-in required.",401);
    const {id}=await params;
    const kind=new URL(request.url).searchParams.get("kind")??"document";
    const db=serviceDb();
    let path:string|null|undefined;
    let bucket:string;
    if(kind==="qr") {
      const {data,error}=await db.from("shops").select("upi_qr_path").eq("id",actor.shopId).single();
      check(error); path=data?.upi_qr_path; bucket=buckets.qr;
    } else if(kind==="proof") {
      const {data,error}=await db.from("payments").select("proof_path,orders!inner(shop_id)").eq("id",z.uuid().parse(id))
        .eq("orders.shop_id",actor.shopId).maybeSingle();
      check(error); path=data?.proof_path; bucket=buckets.proof;
    } else {
      const {data,error}=await db.from("order_files").select("path,orders!inner(shop_id)").eq("id",z.uuid().parse(id))
        .eq("orders.shop_id",actor.shopId).maybeSingle();
      check(error); path=data?.path; bucket=buckets.document;
    }
    if(!path) throw new RequestError("File not found.",404);
    return NextResponse.redirect(await signFile(bucket,path),{headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}});
  } catch(error){return failure(error);}
}
