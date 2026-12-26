#!/usr/bin/env python3
"""Install QuickPrint as a per-user macOS LaunchAgent."""
import argparse
import os
from pathlib import Path
import plistlib
import subprocess
import sys

LABEL = "in.quickprint.print-agent"


def main():
    if sys.platform!="darwin":
        raise SystemExit("This installer requires macOS.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config",type=Path,required=True)
    args = parser.parse_args()
    config = args.config.resolve(strict=True)
    if config.stat().st_mode & 0o077:
        raise SystemExit("Run chmod 600 on the agent config before installing.")
    agent = Path(__file__).with_name("agent.py").resolve(strict=True)
    base = Path.home()/"Library"/"LaunchAgents"
    base.mkdir(parents=True,exist_ok=True)
    path = base/f"{LABEL}.plist"
    domain = f"gui/{os.getuid()}"
    if path.exists():
        subprocess.run(["launchctl","bootout",domain,str(path)],capture_output=True)
    with path.open("wb") as plist:
        plistlib.dump({"Label":LABEL,"ProgramArguments":[sys.executable,str(agent),"--config",str(config)],
                       "RunAtLoad":True,"KeepAlive":True,"ThrottleInterval":15,
                       "ProcessType":"Background"},plist)
    subprocess.run(["launchctl","bootstrap",domain,str(path)],check=True)
    print(f"Installed {LABEL}. Run launchctl print {domain}/{LABEL} to inspect it.")


if __name__=="__main__":
    main()
