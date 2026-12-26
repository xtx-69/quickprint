"""Render untrusted input into a new, image-only PDF before passing it to CUPS."""
from pathlib import Path
import json
import resource
import sys
import tempfile

import pypdfium2 as pdfium
from PIL import Image, ImageOps
from reportlab.pdfgen.canvas import Canvas

PAPER = {"A4": (595.28, 841.89), "A3": (841.89, 1190.55)}
Image.MAX_IMAGE_PIXELS = 36_000_000


def fit(width, height, target_width, target_height):
    return min(target_width / width, target_height / height)


def photo_page(path, size, mono, jpeg):
    with Image.open(path) as source:
        if source.width * source.height > Image.MAX_IMAGE_PIXELS:
            raise ValueError("Image exceeds pixel limit")
        image = ImageOps.exif_transpose(source)
        if image.width > image.height:
            image = image.transpose(Image.Transpose.ROTATE_90)
        image.thumbnail(size, Image.Resampling.LANCZOS)
        rgba = image.convert("RGBA")
        rgb = Image.new("RGB", rgba.size, "white")
        rgb.paste(rgba, mask=rgba.getchannel("A"))
        (rgb.convert("L") if mono else rgb).save(jpeg, format="JPEG", quality=94)
        return rgb.size


def pdf_page(page, size, mono, jpeg):
    width, height = page.get_size()
    if not (1 <= width <= 20000 and 1 <= height <= 20000):
        raise ValueError("PDF page dimensions are unsupported")
    rotate = width > height
    scale = fit(height if rotate else width, width if rotate else height, *size)
    bitmap = page.render(scale=scale,rotation=90 if rotate else 0,grayscale=mono,optimize_mode="print")
    try:
        image = bitmap.to_pil()
        image.save(jpeg,format="JPEG",quality=94)
        return image.size
    finally:
        bitmap.close()


def place(canvas, width, height, jpeg, size):
    scale = fit(*size,width-24,height-24)
    x, y = (width-size[0]*scale)/2, (height-size[1]*scale)/2
    canvas.drawImage(str(jpeg),x,y,width=width-2*x,height=height-2*y)


def render(manifest):
    options = manifest["options"]
    width, height = PAPER[options["paper"]]
    dpi = 220 if options["service"]=="photo" else 170
    size = (int((width-24)*dpi/72),int((height-24)*dpi/72))
    mono = options["ink"]=="mono"
    copies = options["copies"]
    files = manifest["files"]
    count = sum(len(item["pages"]) for item in files)
    if not 1<=copies<=50 or not 1<=len(files)<=5 or not 1<=count<=200 or count*copies>1000:
        raise ValueError("Print order exceeds rendering limits")
    with tempfile.TemporaryDirectory(dir=Path(manifest["output"]).parent,prefix="render-") as scratch:
        images = []
        for file in files:
            path = Path(file["path"])
            pages = file["pages"]
            if file["mime"]=="application/pdf":
                with pdfium.PdfDocument(path) as source:
                    if not 1<=len(source)<=200 or not all(1<=index<=len(source) for index in pages):
                        raise ValueError("PDF page selection could not be rendered")
                    source.init_forms()
                    for index in pages:
                        jpeg = Path(scratch)/f"{len(images)}.jpg"
                        page = source[index-1]
                        try:
                            images.append((jpeg,pdf_page(page,size,mono,jpeg)))
                        finally:
                            page.close()
            else:
                if pages != [1]:
                    raise ValueError("Invalid image page selection")
                jpeg = Path(scratch)/f"{len(images)}.jpg"
                images.append((jpeg,photo_page(path,size,mono,jpeg)))
            if options["sides"]=="double" and len(pages)%2:
                images.append(None)
        canvas = Canvas(manifest["output"],pagesize=(width,height),pageCompression=1)
        for _ in range(copies):
            for image in images:
                if image:
                    place(canvas,width,height,*image)
                canvas.showPage()
        canvas.save()


if __name__=="__main__":
    resource.setrlimit(resource.RLIMIT_CPU,(150,150))
    resource.setrlimit(resource.RLIMIT_FSIZE,(350_000_000,350_000_000))
    try:
        render(json.loads(Path(sys.argv[1]).read_text()))
    except Exception:
        print("A document could not be safely rendered.",file=sys.stderr)
        sys.exit(1)
