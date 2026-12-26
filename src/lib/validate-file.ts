import "server-only";
import sharp from "sharp";
import { PDFDocument } from "pdf-lib";
import { MAX_FILE, MAX_PAGES } from "./spec";
import { RequestError } from "./server";

export async function validateFile(bytes:Buffer,mime:string,declaredSize:number) {
  if(bytes.byteLength !== declaredSize || bytes.byteLength>MAX_FILE) throw new RequestError("The uploaded file size does not match.");
  if(mime==="application/pdf") {
    if(bytes.subarray(0,5).toString() !== "%PDF-") throw new RequestError("Choose a valid PDF file.");
    try {
      const pdf=await PDFDocument.load(bytes,{throwOnInvalidObject:true,updateMetadata:false});
      const pages=pdf.getPageCount();
      if(pages<1 || pages>MAX_PAGES) throw new RequestError("PDFs must contain 1–200 pages.");
      return pages;
    } catch(error) {
      if(error instanceof RequestError) throw error;
      throw new RequestError("This PDF is damaged or password protected.");
    }
  }
  try {
    const photo=sharp(bytes,{limitInputPixels:36000000,failOn:"warning"});
    const metadata=await photo.metadata();
    if(metadata.format!==(mime==="image/jpeg"?"jpeg":"png") || (metadata.pages ?? 1)!==1) throw Error("Invalid image");
    await photo.resize({width:320,withoutEnlargement:true}).toBuffer();
    return 1;
  } catch { throw new RequestError("Choose a readable JPG or PNG image under 36 megapixels."); }
}
