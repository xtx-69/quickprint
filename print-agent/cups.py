"""Local macOS CUPS adapter. Commands always address the loopback scheduler."""
import os
import plistlib
import pwd
import re
import subprocess
from urllib.parse import quote

QUEUE = re.compile(r"^[A-Za-z0-9_.-]{1,127}$")
CHOICE = re.compile(r"^[A-Za-z0-9_.-]+$")
FAILED_REASONS = ("offline", "paused", "door-open", "cover-open", "media-empty", "media-jam",
                  "toner-empty", "marker-supply-empty", "cups-waiting-for-job-completed")
BIN = "/usr/bin/"
HOST = "/private/var/run/cupsd"
IPP_HOST = "ipp://" + quote(HOST, safe="")


def command(name, *args, timeout=12):
    binary = "/usr/sbin/ioreg" if name == "ioreg" else BIN + name
    return subprocess.run([binary, *args], capture_output=True,
                          encoding="utf-8", errors="replace", timeout=timeout,
                          env={"PATH": "/usr/bin:/bin", "LC_ALL": "C", "CUPS_SERVER": HOST})


def ipp(path, operation, attributes, extra=""):
    test = f"""{{
  OPERATION {operation}
  GROUP operation-attributes-tag
  ATTR charset attributes-charset utf-8
  ATTR naturalLanguage attributes-natural-language en
  ATTR name requesting-user-name "{pwd.getpwuid(os.getuid()).pw_name}"
  ATTR uri {"job-uri" if operation == "Get-Job-Attributes" else "printer-uri"} ipp://localhost{path}
  {extra}
  ATTR keyword requested-attributes {",".join(attributes)}
  STATUS successful-ok
}}
"""
    result = subprocess.run([BIN + "ipptool", "-X", "-T", "5", "-V", "1.1", IPP_HOST + path, "/dev/stdin"],
                            input=test.encode(), capture_output=True, timeout=12)
    if result.returncode:
        return []
    try:
        return plistlib.loads(result.stdout)["Tests"][0]["ResponseAttributes"]
    except (ValueError, KeyError, IndexError, TypeError, plistlib.InvalidFileException):
        return []


def fields(groups):
    return {key: value for group in groups for key, value in group.items()}


def values(value):
    return value if isinstance(value, list) else [value] if value is not None else []


def ppd_choices(output):
    result = {}
    for line in output.splitlines():
        label, separator, options = line.partition(":")
        if separator and "/" in label:
            key = label.split("/", 1)[0]
            result[key] = [item.lstrip("*") for item in options.split()]
    return result


def capability_map(ppd, attributes):
    paper, ink, sides = {}, {}, {}
    for size, keyword in [("A4", "iso_a4_210x297mm"), ("A3", "iso_a3_297x420mm")]:
        if size in ppd.get("PageSize", []):
            paper[size] = "PageSize=" + size
        elif keyword in values(attributes.get("media-supported")):
            paper[size] = "media=" + keyword
    for key in ("ColorModel", "ColorMode", "Ink", "EPColorMode"):
        for choice in ppd.get(key, []):
            if choice.lower() in ("gray", "grayscale", "greyscale", "black", "blackonly", "mono", "monochrome"):
                ink.setdefault("mono", key + "=" + choice)
            if choice.lower() in ("rgb", "cmyk", "color", "colour", "colorink"):
                ink.setdefault("colour", key + "=" + choice)
    for mode, keyword in [("mono", "monochrome"), ("colour", "color")]:
        if keyword in values(attributes.get("print-color-mode-supported")):
            ink.setdefault(mode, "print-color-mode=" + keyword)
    if "None" in ppd.get("Duplex", []):
        sides["single"] = "Duplex=None"
    elif "one-sided" in values(attributes.get("sides-supported")) or not ppd.get("Duplex"):
        sides["single"] = "sides=one-sided"
    if "DuplexNoTumble" in ppd.get("Duplex", []):
        sides["double"] = "Duplex=DuplexNoTumble"
    elif "two-sided-long-edge" in values(attributes.get("sides-supported")):
        sides["double"] = "sides=two-sided-long-edge"
    return {"paper":paper,"ink":ink,"sides":sides}


class Cups:
    def __init__(self, config):
        self.config = config

    def discover(self, queue):
        if not QUEUE.fullmatch(queue):
            return False, None, {}
        uri = f"/printers/{queue}"
        attributes = fields(ipp(uri, "Get-Printer-Attributes", [
            "printer-state", "printer-state-reasons", "printer-is-accepting-jobs",
            "media-supported", "sides-supported", "print-color-mode-supported",
        ]))
        device = command("lpstat", "-h", HOST, "-v", queue)
        if device.returncode or not attributes:
            return False, None, {}
        options = command("lpoptions", "-h", HOST, "-p", queue, "-l")
        ppd = ppd_choices(options.stdout)
        detected = capability_map(ppd, attributes)
        local = self.config.get(queue, {})
        for category, overrides in local.get("options", {}).items():
            for value, option in overrides.items():
                key, _, choice = option.partition("=")
                if category in detected and choice in ppd.get(key, []) and CHOICE.fullmatch(key) and CHOICE.fullmatch(choice):
                    # Double-sided modes must be hardware duplex, as reported above.
                    if category != "sides" or value != "double":
                        detected[category][value] = option
        state = str(attributes.get("printer-state","")).split("(",1)[0]
        reasons = values(attributes.get("printer-state-reasons"))
        online = state in ("3","4","idle","processing") and attributes.get("printer-is-accepting-jobs") in (True,1,"true")
        online = online and not any(reason in str(item) for item in reasons for reason in FAILED_REASONS)
        if "usb://" in device.stdout.lower():
            usb_match = local.get("usb_match","").strip().casefold()
            devices = command("ioreg", "-p", "IOUSB", "-l", "-w", "0")
            online = online and bool(usb_match) and not devices.returncode and usb_match in devices.stdout.casefold()
        elif local.get("usb_match"):
            online = False
        photo = []
        for key, choice in local.get("photo_options", {}).items():
            if key not in ("PageSize","Duplex","ColorModel","ColorMode","Ink","EPColorMode") and choice in ppd.get(key, []) and CHOICE.fullmatch(key) and CHOICE.fullmatch(choice):
                photo.append(f"{key}={choice}")
        return online, detected, photo

    def submit(self, queue, title, pdf, options):
        flags = [flag for option in options for flag in ("-o", option)]
        result = command("lp", "-h", HOST, "-d", queue, "-t", title, "-n", "1",
                         "-o", "job-sheets=none", *flags, "--", str(pdf), timeout=50)
        match = re.search(r"request id is " + re.escape(queue) + r"-(\d+)\b", result.stdout)
        if result.returncode or not match:
            raise RuntimeError("CUPS did not return a confirmed job ID. Inspect the queue before retrying.")
        return int(match.group(1))

    def find(self, queue, title):
        groups = ipp(f"/printers/{queue}", "Get-Jobs", ["job-id","job-name"],
                     "ATTR keyword which-jobs all\n  ATTR integer limit 200")
        matches = [item.get("job-id") for item in groups if item.get("job-name")==title and isinstance(item.get("job-id"),int)]
        return matches[0] if len(matches)==1 else None

    def state(self, cups_id, title):
        result = fields(ipp(f"/jobs/{cups_id}", "Get-Job-Attributes", [
            "job-id","job-state","job-name","job-state-reasons",
        ]))
        if result.get("job-name")!=title:
            return "missing", ""
        state = str(result.get("job-state","")).split("(",1)[0]
        reason = ", ".join(map(str,values(result.get("job-state-reasons"))))
        if state in ("9","completed"):
            if "completed-with-errors" in reason:
                return "failed", reason
            return "complete", reason
        if state in ("7","8","canceled","aborted"):
            return "failed", reason
        return "processing", reason
