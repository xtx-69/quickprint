import type { DetectedPrinter, PrinterState } from "./spec";

export type AdminPrinterState=PrinterState|"disabled"|"agent_offline"|"unassigned";
export type ApprovalOrder={id:string;reference:string;amount:number;page_count:number;printer_id:string;can_print:boolean};
export type AdminActivitySnapshot={
  orders:ApprovalOrder[];
  pendingCount:number;
  printers:{id:string;name:string;state:AdminPrinterState}[];
  detected:(DetectedPrinter&{agentId:string;agentName:string})[];
};

export function canQueuePrint(paymentStatus:string|null|undefined) {
  return paymentStatus==="paid"||paymentStatus==="cash_pending"||paymentStatus==="cash_received";
}

export const connectionLabels:Record<AdminPrinterState,string>={
  ready:"Online",busy:"Printing",paper_jam:"Paper jam",out_of_paper:"Out of paper",
  cover_open:"Cover open",usb_disconnected:"USB disconnected",paused:"Queue paused",communication_error:"Printer communication error",
  needs_attention:"Printer needs attention",unavailable:"Printer unavailable",
  disabled:"Disabled",agent_offline:"Print agent offline",unassigned:"No print agent assigned",
};
