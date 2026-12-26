import Link from "next/link";
import { ChartNoAxesCombined, ClipboardList, LayoutDashboard, ListOrdered, LogOut, Printer, Settings, Tags, Wallet } from "lucide-react";
import { signOut } from "@/app/admin/actions";
import { AdminActivityProvider,AdminApprovalPopup } from "./admin-activity";
import { Brand } from "./brand";
import { Button } from "./ui/button";

export const adminNav=[
  {id:"dashboard",name:"Dashboard",icon:LayoutDashboard},{id:"orders",name:"Orders",icon:ClipboardList},
  {id:"printers",name:"Printers",icon:Printer},{id:"queue",name:"Print Queue",icon:ListOrdered},
  {id:"pricing",name:"Pricing Management",icon:Tags},{id:"payments",name:"Payment Management",icon:Wallet},
  {id:"reports",name:"Reports",icon:ChartNoAxesCombined},{id:"settings",name:"Settings",icon:Settings},
];
export function AdminFrame({section,title,description,children}:{section:string;title:string;description?:string;children:React.ReactNode}) {
  return <AdminActivityProvider><div className="admin-shell"><aside className="admin-sidebar">
    <Brand/><nav aria-label="Admin navigation">{adminNav.map(({id,name,icon:Icon})=><Link key={id} href={`/admin/${id}`} aria-current={section===id?"page":undefined}><Icon size={18}/><span>{name}</span></Link>)}</nav>
    <form action={signOut}><Button type="submit" variant="quiet"><LogOut size={17}/>Sign out</Button></form>
  </aside><main className="admin-main"><header className="admin-head"><h1>{title}</h1>{description&&<p className="muted">{description}</p>}<AdminApprovalPopup/></header>{children}</main></div></AdminActivityProvider>;
}
