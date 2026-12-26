import { z } from "zod";
export const MAX_FILE = 12 * 1024 * 1024;
export const MAX_PAGES = 200;
export const fileTypes = ["application/pdf","image/jpeg","image/png"] as const;
export const paper = z.enum(["A4","A3"]);
export const ink = z.enum(["mono","colour"]);
export const sides = z.enum(["single","double"]);
export const service = z.enum(["document","photo"]);
export const options = z.object({
  printerId:z.uuid(), service, paper, ink, sides, copies:z.number().int().min(1).max(50),
  speed:z.enum(["standard","urgent"]),
});
export const selection = z.object({
  autoPrinter:z.boolean().optional(),
  options, files:z.array(z.object({id:z.uuid(), pages:z.array(z.number().int().min(1).max(MAX_PAGES)).min(1).max(MAX_PAGES)})).min(1).max(5),
});
export const uploadStart = z.object({
  kind:z.enum(["document","proof"]), mime:z.enum(fileTypes), bytes:z.number().int().min(1).max(MAX_FILE),
  name:z.string().trim().min(1).max(180).regex(/^[^\x00-\x1f\x7f/\\]+$/),
});
export const submit = selection.extend({
  total:z.number().int().min(0).max(2147483647), method:z.enum(["upi","cash"]),
  utr:z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6,35}$/).optional(), proof:z.uuid().optional(),
});
export const capabilities = z.object({paper:z.array(paper),ink:z.array(ink),sides:z.array(sides)});
export const printerStates = ["ready","busy","paper_jam","out_of_paper","cover_open","usb_disconnected","paused","communication_error","needs_attention","unavailable"] as const;
export type PrinterState = typeof printerStates[number];
export type DetectedPrinter = {queue:string;model:string};
export type Options = z.infer<typeof options>;
export type Printer = { id:string; name:string; is_default:boolean; online?:boolean; services:z.infer<typeof service>[];
  capabilities:Partial<z.infer<typeof capabilities>> };
export type Rule = {id:string; printer_id:string|null; service:Options["service"]; paper:Options["paper"];
  ink:Options["ink"]; sides:Options["sides"]; price:number; enabled:boolean};
export type Storefront = {name:string; location:string; printers:Printer[]; rules:Rule[];
  urgentFee:number|null; minimum:number; serviceFee:number; cash:boolean; upi:boolean; available:boolean};
export type Quote = {ruleId:string; unitPrice:number; pages:number; printedPages:number; subtotal:number;
  urgentFee:number; serviceFee:number; minimum:number; total:number};
export function parsePages(value:string,count:number) {
  if (!value.trim()) return Array.from({length:count},(_,index)=>index+1);
  const selected = new Set<number>();
  for (const part of value.split(",")) {
    const match = part.trim().match(/^(\d{1,3})(?:\s*-\s*(\d{1,3}))?$/);
    if (!match) throw Error("Enter page ranges using commas and hyphens, for example 1-3, 5.");
    const start=Number(match[1]), end=Number(match[2] ?? match[1]);
    if (start < 1 || end < start || end > count) throw Error(`Choose pages between 1 and ${count}.`);
    for (let page=start;page<=end;page++) selected.add(page);
  }
  return [...selected].sort((a,b)=>a-b);
}
