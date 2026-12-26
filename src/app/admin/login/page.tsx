import { redirect } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { AdminForm } from "@/components/admin-form";
import { StoreNav } from "@/components/store-nav";
import { Card } from "@/components/ui/card";
import { adminIdentity } from "@/lib/server";
export const dynamic="force-dynamic";
export const metadata={title:"Admin sign in",robots:{index:false,follow:false}};
export default async function AdminLogin() {
  if(await adminIdentity()) redirect("/admin/dashboard");
  return <><StoreNav checkout/><main className="shell login-main"><Card className="login-card">
    <span className="icon-box"><LockKeyhole size={20}/></span><h1>Admin sign in</h1><p className="muted">Sign in to manage QuickPrint orders and printers.</p>
    <AdminForm login label="Sign in"><label>Admin email<input name="email" type="email" autoComplete="username" required/></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required/></label></AdminForm>
    {!process.env.SUPABASE_SERVICE_ROLE_KEY&&<p className="muted">Connect Supabase to enable admin sign-in.</p>}
  </Card></main></>;
}
