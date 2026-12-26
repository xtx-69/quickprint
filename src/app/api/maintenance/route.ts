import { timingSafeEqual } from "node:crypto";
import { buckets,check,env,failure,json,RequestError,serviceDb } from "@/lib/server";

export const maxDuration=60;
export async function GET(request:Request) {
  try {
    const expected=Buffer.from(`Bearer ${env("CRON_SECRET")}`);
    const actual=Buffer.from(request.headers.get("authorization") ?? "");
    if(actual.length!==expected.length || !timingSafeEqual(actual,expected)) throw new RequestError("Unauthorized.",401);
    const db=serviceDb();
    const cutoff=new Date(Date.now()-3*3600000).toISOString();
    const {data,error}=await db.from("checkouts").select("id,uploads(path,kind,order_id)").lt("expires_at",cutoff)
      .order("expires_at").limit(200);
    check(error);
    for(const kind of ["document","proof"] as const) {
      const paths=(data ?? []).flatMap(row=>row.uploads.filter(item=>!item.order_id && item.kind===kind).map(item=>item.path));
      for(let offset=0;offset<paths.length;offset+=100) {
        const result=await db.storage.from(buckets[kind]).remove(paths.slice(offset,offset+100));
        if(result.error) throw result.error;
      }
    }
    if(data?.length) check((await db.from("checkouts").delete().in("id",data.map(row=>row.id))).error);
    check((await db.from("rate_limits").delete().lt("expires_at",cutoff)).error);
    return json({removed:data?.length ?? 0});
  } catch(error) { return failure(error); }
}
