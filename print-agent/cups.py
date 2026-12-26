"""Local macOS CUPS adapter. Commands always address the loopback scheduler."""
import os
import plistlib
import pwd
import re
import subprocess
from urllib.parse import parse_qs, quote, unquote, urlsplit

QUEUE = re.compile(r"^[A-Za-z0-9_.-]{1,127}$")
CHOICE = re.compile(r"^[A-Za-z0-9_.-]+$")
READY_STATES = ("ready", "busy")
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


def connection_state(attributes):
    if not attributes:
        return "unavailable"
    reasons = [str(item).lower() for item in values(attributes.get("printer-state-reasons"))]
    for needles, state in [
        (("media-jam",), "paper_jam"),
        (("media-empty","media-needed"), "out_of_paper"),
        (("door-open","cover-open"), "cover_open"),
        (("com.epson.com_",), "communication_error"),
        (("offline","shutdown"), "unavailable"),
        (("paused","stopped"), "paused"),
        (("toner-empty","marker-supply-empty"), "needs_attention"),
    ]:
        if any(needle in reason for needle in needles for reason in reasons):
            return state
    state = str(attributes.get("printer-state","")).split("(",1)[0]
    if state in ("5","stopped") or attributes.get("printer-is-accepting-jobs") not in (True,1,"true"):
        return "paused"
    if any(reason.endswith("-error") for reason in reasons):
        return "needs_attention"
    return {"3":"ready","idle":"ready","4":"busy","processing":"busy"}.get(state,"unavailable")


def usb_present(uri, registry, configured_match=""):
    device = urlsplit(uri)
    serial = parse_qs(device.query).get("serial", [""])[0].casefold()
    model = unquote(device.path.strip("/")).strip().casefold()
    listing = registry.casefold()
    if serial:
        serials = re.findall(r'"(?:usb serial number|kusbserialnumberstring)"\s*=\s*"([^"]+)"', listing)
        if serial not in serials:
            return False
    if configured_match:
        return configured_match.strip().casefold() in listing
    return bool(serial or (model and f'"usb product name" = "{model}"' in listing))


class Cups:
    def __init__(self, config):
        self.config = config

    def inventory(self):
        queues = command("lpstat", "-h", HOST, "-v")
        devices = {}
        for line in queues.stdout.splitlines():
            match = re.fullmatch(r"device for ([A-Za-z0-9_.-]+): (\S+)", line)
            if match:
                devices[match[1]] = match[2]
        registry = command("ioreg", "-p", "IOUSB", "-l", "-w", "0") if any(
            uri.lower().startswith("usb://") for uri in devices.values()) else None
        return devices, registry.stdout if registry and not registry.returncode else ""

    def discover(self, queue, inventory=None):
        if not QUEUE.fullmatch(queue):
            return False, None, [], "unavailable"
        devices, registry = inventory if inventory is not None else self.inventory()
        device = devices.get(queue, "")
        if not device:
            return False, None, [], "unavailable"
        uri = f"/printers/{queue}"
        attributes = fields(ipp(uri, "Get-Printer-Attributes", [
            "printer-state", "printer-state-reasons", "printer-is-accepting-jobs",
            "media-supported", "sides-supported", "print-color-mode-supported",
        ]))
        if not attributes:
            return False, None, [], "unavailable"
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
        state = connection_state(attributes)
        if device.lower().startswith("usb://"):
            if not usb_present(device, registry, local.get("usb_match", "")):
                state = "usb_disconnected"
        elif local.get("usb_match"):
            state = "usb_disconnected"
        photo = []
        for key, choice in local.get("photo_options", {}).items():
            if key not in ("PageSize","Duplex","ColorModel","ColorMode","Ink","EPColorMode") and choice in ppd.get(key, []) and CHOICE.fullmatch(key) and CHOICE.fullmatch(choice):
                photo.append(f"{key}={choice}")
        return state in READY_STATES, detected, photo, state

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
