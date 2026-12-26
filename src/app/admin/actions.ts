"use server";
import { randomBytes,createHash } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { adminIdentity,authClient,buckets,check,rate,RequestError,serviceDb } from "@/lib/server";
import { ink,paper,service,sides } from "@/lib/spec";
import { validateFile } from "@/lib/validate-file";

export type FormState = { error?:string; message?:string; token?:string };
const text=z.string().trim().min(1).max(120);
const queue=z.string().regex(/^[A-Za-z0-9_.-]{1,127}$/);
const vpa=z.string().trim().max(125).regex(/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$/);
const money=z.string().trim().regex(/^\d{1,6}(\.\d{1,2})?$/).transform(value=>Math.round(Number(value)*100)).pipe(z.number().int().min(0).max(10000000));
const uuid=z.uuid();
const field=(form:FormData,key:string)=>String(form.get(key)??"");
const tick=(form:FormData,key:string)=>form.get(key)==="on";
function errorState(error:unknown):FormState {
  if(error instanceof RequestError) return {error:error.message};
  if(error instanceof z.ZodError) return {error:"Check the form fields and try again."};
  return {error:"QuickPrint could not save the change. Try again."};
}
export async function signIn(_:FormState,form:FormData):Promise<FormState> {
  try {
    await rate("admin-signin",15,900);
    const email=z.email().max(254).parse(field(form,"email"));
    const password=z.string().min(1).max(256).parse(field(form,"password"));
    const auth=await authClient();
    const response=await auth.auth.signInWithPassword({email,password});
    if(response.error) return {error:"Sign-in failed. Check your administrator credentials."};
    if(!await adminIdentity()){
      await auth.auth.signOut({scope:"local"});
      return {error:"This account does not have access to this shop."};
    }
  } catch(error) { return errorState(error); }
  redirect("/admin/dashboard");
}
export async function signOut() {
  await (await authClient()).auth.signOut({scope:"local"});
  redirect("/admin/login");
}
export async function adminAction(_:FormState,form:FormData):Promise<FormState> {
  try {
    const actor=await adminIdentity();
    if(!actor) throw new RequestError("Sign in again to continue.",401);
    const db=serviceDb(), action=field(form,"action"), target=field(form,"id");
    if(action==="order" || action==="payment") {
      const event=field(form,"event");
      const note=z.string().trim().max(400).parse(field(form,"note"));
      const id=uuid.parse(target);
      const approveAndPrint=action==="order"&&event==="approve_and_print";
      let rpc;
      if(approveAndPrint) {
        rpc=db.rpc("qp_approve_and_print",{p_admin:actor.id,p_order:id,p_note:note});
      } else if(action==="order") {
        rpc=db.rpc("qp_admin_order",{p_admin:actor.id,p_order:id,p_action:event,p_note:note});
      } else {
        rpc=db.rpc("qp_admin_payment",{p_admin:actor.id,p_payment:id,p_action:event,p_note:note});
      }
      check((await rpc).error);
      revalidatePath("/admin","layout");
      return {message:approveAndPrint?"Approved and sent to the print queue.":"Saved."};
    }
    if(actor.role!=="owner") throw new RequestError("Owner access is required.",403);
    if(action==="use_detected_printer") {
      const {error}=await db.rpc("qp_use_detected_printer",{
        p_admin:actor.id,p_agent:uuid.parse(field(form,"agentId")),p_queue:queue.parse(field(form,"queue")),
      });
      check(error);
      revalidatePath("/admin","layout");
      return {message:"Default printer updated."};
    }
    let data:Record<string,unknown>;
    let token:string|undefined;
    let previousQr:string|null=null;
    let uploadedQr:string|null=null;
    if(action==="shop") {
      data={name:text.parse(field(form,"name")),location:z.string().trim().max(300).parse(field(form,"location")),
        minimum:money.parse(field(form,"minimum")),serviceFee:money.parse(field(form,"serviceFee")),
        urgentFee:tick(form,"urgentEnabled")?money.parse(field(form,"urgentFee")):null};
    } else if(action==="payment_settings") {
      const upiEnabled=tick(form,"upiEnabled"), id=field(form,"upiVpa").trim(), name=field(form,"upiName").trim();
      data={upiEnabled,cashEnabled:tick(form,"cashEnabled"),upiVpa:upiEnabled||id?vpa.parse(id):"",
        upiName:upiEnabled||name?text.parse(name):""};
      const image=form.get("qr");
      if(image instanceof File && image.size) {
        if(image.size>1024*1024 || !["image/png","image/jpeg"].includes(image.type)) throw new RequestError("Upload a JPG or PNG QR image under 1 MB.");
        const bytes=Buffer.from(await image.arrayBuffer());
        await validateFile(bytes,image.type,image.size);
        const prior=await db.from("shops").select("upi_qr_path").eq("id",actor.shopId).single();
        check(prior.error);
        previousQr=prior.data?.upi_qr_path??null;
        uploadedQr=`${actor.shopId}/${crypto.randomUUID()}`;
        const {error}=await db.storage.from(buckets.qr).upload(uploadedQr,bytes,{contentType:image.type,cacheControl:"0"});
        if(error) throw new RequestError("The QR image could not be uploaded.");
        data.qrPath=uploadedQr;
      }
    } else if(action==="printer") {
      data={id:target?uuid.parse(target):"",agentId:field(form,"agentId")?uuid.parse(field(form,"agentId")):"",
        name:text.parse(field(form,"name")),model:text.parse(field(form,"model")),queue:queue.parse(field(form,"queue")),
        connection:z.enum(["USB","Network"]).parse(field(form,"connection")),enabled:tick(form,"enabled"),isDefault:tick(form,"isDefault"),
        services:z.array(service).max(2).parse(form.getAll("service"))};
    } else if(action==="pricing") {
      const printerId=field(form,"printerId");
      data={printerId:printerId?uuid.parse(printerId):"",service:service.parse(field(form,"service")),paper:paper.parse(field(form,"paper")),
        ink:ink.parse(field(form,"ink")),sides:sides.parse(field(form,"sides")),price:money.parse(field(form,"price")),enabled:tick(form,"enabled")};
    } else if(action==="agent") {
      token=randomBytes(32).toString("base64url");
      data={name:text.parse(field(form,"name")),hash:createHash("sha256").update(token).digest("hex")};
    } else if(action==="revoke_agent") {
      data={id:uuid.parse(target)};
    } else {
      throw new RequestError("Unknown settings action.");
    }
    const {error}=await db.rpc("qp_configure",{p_admin:actor.id,p_action:action,p_data:data});
    if(error && uploadedQr) await db.storage.from(buckets.qr).remove([uploadedQr]);
    check(error);
    if(previousQr) await db.storage.from(buckets.qr).remove([previousQr]);
    revalidatePath("/admin","layout");
    return {message:"Saved.",token};
  } catch(error){return errorState(error);}
}
