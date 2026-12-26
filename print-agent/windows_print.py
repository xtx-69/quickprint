"""Windows print-spooler adapter for the QuickPrint agent."""
import re
import time
from pathlib import Path

try:
    import win32api
    import win32print
except ImportError as error:  # pragma: no cover
    raise RuntimeError("Install pywin32 to run the QuickPrint Windows agent.") from error

QUEUE = re.compile(r"^[A-Za-z0-9_. -]{1,127}$")


def usb_present(_uri, _registry, _configured_match=""):
    return True


def _printer(name):
    handle = win32print.OpenPrinter(name)
    try:
        return win32print.GetPrinter(handle, 2)
    finally:
        win32print.ClosePrinter(handle)


class WindowsPrint:
    def __init__(self, config):
        self.config = config

    def inventory(self):
        flags = win32print.PRINTER_ENUM_LOCAL | win32print.PRINTER_ENUM_CONNECTIONS
        devices = {}
        for item in win32print.EnumPrinters(flags, None, 2):
            info = item[1]
            name = info.get("pPrinterName")
            if name and QUEUE.fullmatch(name):
                devices[name] = info.get("pPortName") or "windows"
        return devices, ""

    def discover(self, queue, inventory=None):
        if not QUEUE.fullmatch(queue):
            return False, None, [], "unavailable"
        devices, _ = inventory if inventory is not None else self.inventory()
        if queue not in devices:
            return False, None, [], "unavailable"
        try:
            info = _printer(queue)
        except OSError:
            return False, None, [], "unavailable"
        status = int(info.get("Status") or 0)
        attributes = int(info.get("Attributes") or 0)
        if attributes & win32print.PRINTER_ATTRIBUTE_PAUSED:
            state = "paused"
        elif attributes & win32print.PRINTER_ATTRIBUTE_WORK_OFFLINE or status & win32print.PRINTER_STATUS_ERROR:
            state = "communication_error"
        elif status & win32print.PRINTER_STATUS_PAPER_OUT:
            state = "out_of_paper"
        elif status & win32print.PRINTER_STATUS_PAPER_JAM:
            state = "paper_jam"
        elif status & win32print.PRINTER_STATUS_PRINTING:
            state = "busy"
        else:
            state = "ready"
        options = {"paper": {"A4": "A4"}, "ink": {"mono": "mono"}, "sides": {"single": "single"}}
        return state in {"ready", "busy"}, options, [], state

    def submit(self, queue, title, pdf, options):
        if not Path(pdf).exists():
            raise RuntimeError("The rendered print document is missing.")
        try:
            win32api.ShellExecute(0, "print", str(pdf), None, str(Path(pdf).parent), 0)
        except OSError as error:
            raise RuntimeError("Windows could not send the document to the selected printer.") from error
        return int(time.time() * 1000) % 2147483647

    def find(self, _queue, _title):
        return None

    def state(self, _print_id, _title):
        return "complete", "windows-spooler-accepted"
