import { cookies } from "next/headers";
import { z } from "zod";
import QRCode from "qrcode";
import { body,buckets,check,failure,json,rate,RequestError,serviceDb,shopRow,signFile } from "@/lib/server";
import { selection,submit,uploadStart } from "@/lib/spec";
import { validateFile } from "@/lib/validate-file";

export const maxDuration=60;
const cookieName="quickprint_checkout";

export async function POST(request:Request,{params}:{params:Promise<{action:string}>}) {
  try {
    const {action}=await params;
    if(!["session","upload","validate","quote","submit"].includes(action)) throw new RequestError("Unknown checkout action.",404);
    if(request.headers.get("sec-fetch-site")==="cross-site") throw new RequestError("Open checkout from the QuickPrint website.",403);
    const input=await body(request);
    const db=serviceDb(), cookieStore=await cookies();
    if(action==="session") {
      await rate("checkout-session",16,3600);
      const shop=await shopRow();
      const {data,error}=await db.from("checkouts").insert({shop_id:shop.id}).select("id").single();
      check(error);
      cookieStore.set(cookieName,data!.id,{httpOnly:true,sameSite:"strict",secure:process.env.NODE_ENV==="production",path:"/api/checkout",maxAge:5400});
      return json({ok:true});
    }
    const cookie=cookieStore.get(cookieName)?.value;
    if(!z.uuid().safeParse(cookie).success) throw new RequestError("Your checkout expired. Reload to start again.",410);
    await rate(`checkout-network-${action}`,action==="quote"?300:100,3600);
    await rate(`checkout-${action}`,action==="quote"?100:24,600,cookie);
    const checkout=await db.from("checkouts").select("id,shop_id,reference").eq("id",cookie!)
      .gt("expires_at",new Date().toISOString()).maybeSingle();
    check(checkout.error);
    if(!checkout.data) throw new RequestError("Your checkout expired. Reload to start again.",410);
    if(action==="upload") {
      const item=uploadStart.parse(input);
      if(item.kind==="proof" && item.mime==="application/pdf") throw new RequestError("Choose a JPG or PNG screenshot.");
      const id=crypto.randomUUID(), path=`${checkout.data.shop_id}/${cookie}/${id}`;
      const insert=await db.rpc("qp_register_upload",{p_checkout:cookie,p_id:id,p_kind:item.kind,p_path:path,
        p_name:item.name,p_mime:item.mime,p_bytes:item.bytes});
      check(insert.error);
      const {data,error}=await db.storage.from(buckets[item.kind]).createSignedUploadUrl(path,{upsert:false});
      if(error) throw new RequestError("Could not prepare this upload. Please try again.",503);
      return json({id,url:data.signedUrl,mime:item.mime});
    }
    if(action==="validate") {
      const {id}=z.object({id:z.uuid()}).parse(input);
      const {data,error}=await db.from("uploads").select("*").eq("id",id).eq("checkout_id",cookie!).is("order_id",null).maybeSingle();
      check(error);
      if(!data) throw new RequestError("Upload not found.",404);
      if(data.pages) return json({pages:data.pages});
      const {data:blob,error:downloadError}=await db.storage.from(data.kind==="proof"?buckets.proof:buckets.document).download(data.path);
      if(downloadError || !blob) throw new RequestError("Upload the file before validating it.");
      const pages=await validateFile(Buffer.from(await blob.arrayBuffer()),data.mime,data.bytes);
      const update=await db.from("uploads").update({pages}).eq("id",id).eq("checkout_id",cookie!);
      check(update.error);
      return json({pages});
    }
    if(action==="quote") {
      const item=selection.parse(input);
      const {data,error}=await db.rpc(item.autoPrinter?"qp_auto_quote":"qp_quote",
        {p_checkout:cookie,p_options:item.options,p_files:item.files});
      check(error);
      const {quote,printerId,printerName}=item.autoPrinter?data:{quote:data,printerId:item.options.printerId};
      const shop=await shopRow();
      let upi=null;
      if(shop.upi_enabled && quote.total>0) {
        const query=new URLSearchParams({pa:shop.upi_vpa,pn:shop.upi_name,am:(quote.total/100).toFixed(2),
          tr:checkout.data.reference,tn:checkout.data.reference,cu:"INR"});
        const intent=`upi://pay?${query.toString().replaceAll("+","%20")}`;
        upi={vpa:shop.upi_vpa,name:shop.upi_name,intent,qr:await QRCode.toDataURL(intent,{width:320,margin:2}),
          staticQr:shop.upi_qr_path ? await signFile(buckets.qr,shop.upi_qr_path).catch(()=>null) : null};
      }
      return json({quote,printerId,printerName,reference:checkout.data.reference,cash:shop.cash_enabled,upi});
    }
    if(action==="submit") {
      const item=submit.parse(input);
      const {data,error}=await db.rpc("qp_submit",{p_checkout:cookie,p_options:item.options,p_files:item.files,
        p_total:item.total,p_method:item.method,p_reference:item.utr ?? null,p_proof:item.proof ?? null});
      check(error);
      return json(data,201);
    }
    throw new RequestError("Unknown checkout action.",404);
  } catch(error) { return failure(error); }
}
