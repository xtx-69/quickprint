#!/usr/bin/env python3
"""Outbound-only QuickPrint agent for macOS CUPS or Windows spooler."""
import argparse
import fcntl
import json
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import unquote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

if sys.platform == "darwin":
    from cups import Cups as PrintAdapter, usb_present
elif sys.platform == "win32":
    from windows_print import WindowsPrint as PrintAdapter, usb_present
else:
    PrintAdapter = None
    usb_present = lambda *_args: True

MAX_DOWNLOAD = 12 * 1024 * 1024
LOG = logging.getLogger("quickprint")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class ApiError(RuntimeError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


class Backend:
    def __init__(self, config):
        self.url = config["backend_url"].rstrip("/")
        self.token = config["token"]
        self.storage_host = config["storage_host"].lower()
        parsed = urlsplit(self.url)
        if parsed.scheme!="https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError("backend_url must be a valid HTTPS URL")
        if not re.fullmatch(r"[A-Za-z0-9_-]{43}",self.token):
            raise ValueError("Invalid print agent token")
        self.opener = build_opener(NoRedirect)

    def post(self, action, fields=None):
        request = Request(f"{self.url}/api/agent/{action}",
                          json.dumps(fields or {}).encode(),
                          {"Content-Type":"application/json","Authorization":f"Bearer {self.token}"},
                          method="POST")
        try:
            with self.opener.open(request, timeout=20) as response:
                return json.loads(response.read(128000))
        except HTTPError as error:
            raise ApiError(error.code, f"Backend {action} returned HTTP {error.code}") from None

    def get_file(self, url, destination):
        parsed = urlsplit(url)
        if parsed.scheme!="https" or parsed.netloc.lower()!=self.storage_host or not parsed.path.startswith("/storage/v1/object/sign/print-documents/"):
            raise ValueError("Unexpected document download origin")
        with self.opener.open(url, timeout=20) as source, destination.open("wb") as output:
            total = 0
            while block := source.read(65536):
                total += len(block)
                if total>MAX_DOWNLOAD:
                    raise ValueError("Document download exceeds the size limit")
                output.write(block)


class Journal:
    def __init__(self, state_file):
        self.connection = sqlite3.connect(state_file)
        self.connection.row_factory = sqlite3.Row
        self.connection.execute("""create table if not exists jobs (
            id text primary key, lease text not null, queue text not null, title text not null,
            stage text not null, cups_id integer, changed integer not null, error text
        )""")
        self.connection.commit()

    def keep(self, job, title):
        with self.connection:
            self.connection.execute("insert into jobs values(?,?,?,?,?,?,?,?)",
                                    (job["id"],job["lease"],job["queue"],title,"intent",None,int(time.time()),None))

    def change(self, job_id, stage, cups_id=None, error=None):
        with self.connection:
            self.connection.execute("update jobs set stage=?,cups_id=?,changed=?,error=? where id=?",
                                    (stage,cups_id,int(time.time()),error,job_id))

    def open_jobs(self):
        return list(self.connection.execute("select * from jobs where stage not in ('finished','closed') order by changed"))

    def prune(self):
        with self.connection:
            self.connection.execute("delete from jobs where stage in ('finished','closed') and changed<?",
                                    (int(time.time())-30*86400,))


class Agent:
    def __init__(self, backend, cups, journal, staging, configured_queues):
        self.backend = backend
        self.cups = cups
        self.journal = journal
        self.staging = staging
        self.queues = configured_queues
        self.previous_heartbeat = 0
        self.reported = {}

    def beat(self, force=False):
        if not force and time.monotonic()-self.previous_heartbeat<12:
            return
        report = []
        detected = {}
        devices, registry = self.cups.inventory()
        discovered = []
        for queue, uri in devices.items():
            if uri.lower().startswith("usb://") and usb_present(uri, registry):
                model = unquote(urlsplit(uri).path.strip("/")).strip()
                discovered.append({"queue":queue,"model":model[:120] or queue[:120]})
        queues = sorted(devices) if "*" in self.queues else self.queues
        for queue in queues[:40]:
            try:
                online, mapped, photo, state = self.cups.discover(queue, (devices, registry))
            except (OSError, subprocess.SubprocessError, ValueError):
                online, mapped, photo, state = False, None, [], "unavailable"
            detected[queue] = (online,mapped,photo,state)
            if self.reported.get(queue, (None,None,None,None))[3]!=state:
                LOG.info("Printer %s: %s",queue,state)
            report.append({"queue":queue,"online":online,"state":state,
                           "capabilities":{group:list(modes) for group,modes in mapped.items()} if mapped else None})
        result = self.backend.post("heartbeat",{"printers":report,"discoveredUsb":discovered[:40]})
        self.queues = sorted(set(result["queues"])) or self.queues
        self.previous_heartbeat = time.monotonic()
        self.reported = detected

    def event(self, job, event, cups_id=None, error=None):
        return self.backend.post("event",{"job":job["id"],"lease":job["lease"],"event":event,
                                          "cupsId":cups_id,"error":error or ""})

    def process(self, job):
        title = "QuickPrint-" + job["id"]
        try:
            online, detected, photo, _ = self.reported.get(job["queue"],(False,None,[],None))
            if not online or not detected:
                raise RuntimeError("The assigned CUPS printer is unavailable.")
            choices = [detected[group].get(job["options"][group]) for group in ("paper","ink","sides")]
            if not all(choices):
                raise RuntimeError("The printer driver no longer advertises a requested print option.")
            if job["options"]["service"]=="photo":
                choices.extend(photo)
            with tempfile.TemporaryDirectory(dir=self.staging, prefix="job-") as temporary:
                folder = Path(temporary)
                files = []
                for index, item in enumerate(job["files"]):
                    path = folder / str(index)
                    self.backend.get_file(item["url"], path)
                    files.append({"path":str(path),"pages":item["pages"],"mime":item["mime"]})
                    self.beat()
                manifest, output = folder / "manifest.json", folder / "print.pdf"
                manifest.write_text(json.dumps({"files":files,"options":job["options"],"output":str(output)}))
                if self.render(manifest, temporary) or not output.exists():
                    raise RuntimeError("A document could not be rendered for printing.")
                self.beat(force=True)
                online, current, _, _ = self.reported.get(job["queue"],(False,None,[],None))
                if not online or not current or any(current[group].get(job["options"][group])!=choice
                                                    for group,choice in zip(("paper","ink","sides"),choices)):
                    raise RuntimeError("The CUPS printer or its available print options changed.")
                self.journal.keep(job,title)
                self.event(job,"dispatch")
                cups_id = self.cups.submit(job["queue"],title,output,choices)
                self.journal.change(job["id"],"spooled",cups_id)
                LOG.info("Dispatched %s as local CUPS job %s",job["id"],cups_id)
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError, KeyError) as error:
            LOG.warning("Job %s interrupted (%s)",job["id"],type(error).__name__)
            if any(record["id"]==job["id"] for record in self.journal.open_jobs()):
                return
            message = str(error) if type(error) is RuntimeError else "Preparation failed before CUPS submission."
            self.event(job,"fail",error=message[:400])

    def render(self, manifest, temporary):
        deadline = time.monotonic() + 160
        process = subprocess.Popen([sys.executable,str(Path(__file__).with_name("render.py")),str(manifest)],
                                   stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                                   env={"PATH":"/usr/bin:/bin","TMPDIR":temporary})
        try:
            while time.monotonic() < deadline:
                try:
                    return process.wait(timeout=min(12, max(0, deadline-time.monotonic())))
                except subprocess.TimeoutExpired:
                    self.beat()
            raise RuntimeError("Document rendering timed out before printing.")
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()

    def reconcile(self):
        for job in self.journal.open_jobs():
            cups_id = job["cups_id"]
            try:
                if job["stage"]=="intent":
                    cups_id = self.cups.find(job["queue"],job["title"])
                    if cups_id is None:
                        self.event(job,"fail",error="Dispatch was interrupted. Inspect the Mac queue and physical output before retrying.")
                        self.journal.change(job["id"],"closed")
                        continue
                    self.journal.change(job["id"],"spooled",cups_id)
                if job["stage"] in ("intent","spooled"):
                    self.event(job,"spooled",cups_id)
                    if job["stage"]=="intent":
                        continue
                    self.journal.change(job["id"],"watch",cups_id)
                    continue
                state,reason = self.cups.state(cups_id,job["title"])
                if state=="missing" and time.time()-job["changed"]<90:
                    continue
                if state=="processing":
                    self.event(job,"observe",cups_id,reason[:400] if reason not in ("none","job-printing") else None)
                    continue
                if state=="complete":
                    self.event(job,"complete",cups_id)
                else:
                    self.event(job,"fail",cups_id,(f"CUPS {state}: {reason}" if reason else f"CUPS {state}. Inspect the queue and output.")[:400])
                self.journal.change(job["id"],"finished",cups_id)
                LOG.info("Job %s reached CUPS state %s",job["id"],state)
            except ApiError as error:
                if error.code in (400,404,409):
                    self.journal.change(job["id"],"closed",cups_id)
                    LOG.warning("Server closed the lease for job %s",job["id"])
                else:
                    raise

    def run(self, interval):
        while True:
            pause = interval
            try:
                self.beat()
                self.reconcile()
                self.journal.prune()
                job = self.backend.post("claim").get("job")
                if job:
                    self.process(job)
            except (OSError, ApiError, ValueError, subprocess.SubprocessError) as error:
                LOG.warning("Agent will reconnect (%s)",type(error).__name__)
                pause = max(15, interval)
            time.sleep(pause)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config",type=Path,required=True)
    parser.add_argument("--inspect",metavar="CUPS_QUEUE",help="Show detected capabilities without contacting QuickPrint")
    args = parser.parse_args()
    os.umask(0o077)
    config = json.loads(args.config.read_text())
    if PrintAdapter is None:
        raise SystemExit("The QuickPrint agent supports macOS and Windows.")
    cups = PrintAdapter(config.get("printers",{}))
    if args.inspect:
        online, mapping, photo, state = cups.discover(args.inspect)
        print(json.dumps({"online":online,"state":state,"options":mapping,"photo_options":photo},indent=2))
        return
    if sys.platform not in ("darwin", "win32"):
        raise SystemExit("The QuickPrint agent supports macOS and Windows.")
    if args.config.stat().st_mode & 0o077:
        raise SystemExit("Set config permissions to 600 before starting the agent.")
    staging = Path(config.get("state_directory","~/Library/Application Support/QuickPrint")).expanduser()
    staging.mkdir(parents=True,exist_ok=True,mode=0o700)
    if staging.stat().st_mode & 0o077:
        raise SystemExit("Set the QuickPrint state directory permissions to 700.")
    with (staging / "agent.lock").open("a") as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("An agent already owns this state directory.") from None
        for retained in staging.glob("job-*"):
            if retained.is_dir() and not retained.is_symlink():
                shutil.rmtree(retained)
        handler = RotatingFileHandler(staging/"agent.log",maxBytes=1024*1024,backupCount=4)
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        LOG.addHandler(handler)
        LOG.setLevel(logging.INFO)
        journal = Journal(staging/"jobs.sqlite3")
        backend = Backend(config)
        Agent(backend,cups,journal,staging,sorted(config.get("printers",{}))).run(6)


if __name__=="__main__":
    main()
