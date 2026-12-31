"""Builds Sanu Code's Nitro app (apps/mobile-nitro) for release and installs it over the copy on an iPhone.

Run it through `sn phone`. Personal values (the phone, the signing team) are found at run time and
never written to the repository. Build artifacts stay cached in ~/.sanucode/phone-build so repeat
installs are incremental.
"""

import argparse
import ctypes
import fcntl
import json
import os
import plistlib
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

BUNDLE_ID = "com.batchema.sanucode.local"
GITHUB = "https://github.com/batchema/sanucode.git"
REPO = Path(__file__).resolve().parent.parent
HOME = Path.home() / ".sanucode"
CACHE = HOME / "phone-build"
LOG = HOME / "phone.log"
NITRO = Path("apps/mobile-nitro")
PROJECT = NITRO / "ios/ReactNitro.xcodeproj/project.pbxproj"
VENDOR = NITRO / "Modules/T3Markdown/vendor"


class Failure(Exception):
    pass


def say(message):
    print(message, flush=True)


def log_line(message):
    with LOG.open("a") as log:
        log.write(f"\n$ {message}\n")


def run(command, cwd=None, logged=False):
    """Runs a command. Logged commands stream to the log; others return their stdout."""
    if logged:
        log_line(" ".join(str(part) for part in command))
        with LOG.open("a") as log:
            return subprocess.run(command, cwd=cwd, stdout=log, stderr=subprocess.STDOUT).returncode
    result = subprocess.run(command, cwd=cwd, capture_output=True, text=True)
    if result.returncode != 0:
        raise Failure(f"{' '.join(str(part) for part in command[:4])} failed:\n{result.stderr.strip()}")
    return result.stdout


def devicectl(args, temp):
    """Runs a devicectl command and returns its JSON result, or raises with its error message."""
    output = temp / "devicectl.json"
    output.unlink(missing_ok=True)
    result = subprocess.run(
        ["xcrun", "devicectl", *args, "--quiet", "--json-output", str(output)],
        capture_output=True,
        text=True,
    )
    data = json.loads(output.read_text()) if output.exists() else {}
    if result.returncode != 0:
        error = data.get("error", {}).get("userInfo", {}).get("NSLocalizedDescription", {})
        message = error.get("string") if isinstance(error, dict) else None
        raise Failure(message or result.stderr.strip() or "devicectl failed.")
    return data.get("result", {})


def pick_phone(choice, temp):
    devices = devicectl(["list", "devices"], temp).get("devices", [])
    phones = [
        device
        for device in devices
        if device.get("hardwareProperties", {}).get("reality") == "physical"
        and device.get("hardwareProperties", {}).get("deviceType") == "iPhone"
    ]
    name = lambda device: device.get("deviceProperties", {}).get("name", "iPhone")
    udid = lambda device: device.get("hardwareProperties", {}).get("udid", "")
    if choice:
        wanted = choice.casefold()
        matches = [
            device
            for device in phones
            if wanted in (name(device).casefold(), udid(device).casefold(), device["identifier"].casefold())
        ]
        if not matches:
            paired = ", ".join(name(device) for device in phones) or "none"
            raise Failure(f"No iPhone named {choice} is paired with this Mac. Paired iPhones: {paired}.")
        phones = matches
    reachable = [device for device in phones if device.get("connectionProperties", {}).get("tunnelState") != "unavailable"]
    if not reachable:
        if phones:
            names = ", ".join(name(device) for device in phones)
            raise Failure(f"{names} is paired but not connected. Connect it with a cable or to this Mac's Wi-Fi, unlock it, and try again.")
        raise Failure("No iPhone is connected. Connect it with a cable, unlock it, tap Trust, and try again.")
    if len(reachable) > 1:
        if not sys.stdin.isatty():
            names = "\n".join(f"  {name(device)} ({udid(device)})" for device in reachable)
            raise Failure(f"Several iPhones are connected. Choose one with --device:\n{names}")
        for index, device in enumerate(reachable, 1):
            say(f"  {index}. {name(device)} ({udid(device)})")
        answer = input("Install on which iPhone? ").strip()
        if not answer.isdigit() or not 1 <= int(answer) <= len(reachable):
            raise Failure("No iPhone chosen.")
        reachable = [reachable[int(answer) - 1]]
    phone = reachable[0]
    if phone.get("connectionProperties", {}).get("pairingState") != "paired":
        raise Failure(f"{name(phone)} is not paired. Unlock it, tap Trust when it asks about this Mac, and try again.")
    if phone.get("deviceProperties", {}).get("developerModeStatus") == "disabled":
        raise Failure(f"Turn on Developer Mode on {name(phone)} in Settings → Privacy & Security, then try again.")
    return phone["identifier"], name(phone)


def require_unlocked(phone, phone_name, temp, wait=False):
    locked = lambda: devicectl(["device", "info", "lockState", "--device", phone], temp).get("passcodeRequired")
    if not locked():
        return
    if not wait:
        raise Failure(f"{phone_name} is locked. Unlock it and try again.")
    # Phones can lock during a cold build, so wait rather than throw the build away.
    say(f"Unlock {phone_name} to install. Waiting up to 10 minutes.")
    deadline = time.time() + 600
    while locked():
        if time.time() > deadline:
            raise Failure(f"{phone_name} stayed locked, so nothing was installed.")
        time.sleep(2)


def signing_team(choice):
    if choice:
        return choice
    exported = subprocess.run(["defaults", "export", "com.apple.dt.Xcode", "-"], capture_output=True)
    settings = plistlib.loads(exported.stdout) if exported.returncode == 0 else {}
    teams = {}
    for key in ("IDEProvisioningTeamByIdentifier", "IDEProvisioningTeams"):
        for account in settings.get(key, {}).values():
            for team in account:
                if team.get("teamID") and not team.get("isFreeProvisioningTeam"):
                    teams[team["teamID"]] = team.get("teamName", team["teamID"])
    if len(teams) == 1:
        return next(iter(teams))
    if not teams:
        raise Failure("Xcode has no paid Apple developer team. Sign in under Xcode → Settings → Accounts, or pass --team.")
    names = "\n".join(f"  {team} ({teams[team]})" for team in teams)
    raise Failure(f"Xcode has several developer teams. Choose one with --team:\n{names}")


def sync_source(ref, source):
    """Keep unchanged paths and timestamps stable so Xcode can reuse compiled objects."""
    git = ["git", "-C", str(source)]
    if not (source / ".git").is_dir():
        run(["git", "init", "-q", str(source)])
        run([*git, "sparse-checkout", "set", "--no-cone", "/*", "!/.repos/"])

    commit = None
    if ref:
        commit = subprocess.run(
            ["git", "-C", str(REPO), "rev-parse", "--verify", "--quiet", "--end-of-options", f"{ref}^{{commit}}"],
            capture_output=True, text=True,
        ).stdout.strip()

    # Fetch missing blobs from the same place as the commit, even for an offline local ref.
    run([*git, "config", "remote.origin.url", REPO.as_uri() if commit else GITHUB])
    if commit:
        git.extend(["-c", "remote.origin.uploadpack=git -c uploadpack.allowFilter=true upload-pack"])
    label = ref if commit else f"GitHub {ref or 'main'}"
    target = commit or ref or "main"
    if run([*git, "fetch", "-q", "--depth=1", "--filter=blob:none", "--no-tags", "origin", target], logged=True):
        raise Failure(f"Could not fetch {label}. Check the ref and connection. The full log is {LOG}.")
    if run([*git, "checkout", "-qf", "--detach", "FETCH_HEAD"], logged=True):
        raise Failure(f"Could not check out {label}. The full log is {LOG}.")
    run([*git, "clean", "-qfd", "-e", "project.xcworkspace/"])
    summary = run([*git, "log", "-1", "--format=%h %s"]).strip()
    return f"{label} at {summary}"


def clone(source, destination):
    """Makes an APFS copy-on-write clone of a whole directory in one call."""
    if ctypes.CDLL(None, use_errno=True).clonefile(os.fsencode(source), os.fsencode(destination), 0):
        shutil.copytree(source, destination, symlinks=True)


def lockfile_body(path):
    text = path.read_text()
    return text.split("\n---\n", 1)[1] if "\n---\n" in text else text


def install_dependencies(source, node):
    lockfile = source / "pnpm-lock.yaml"
    stamp = CACHE / "installed-lock.yaml"
    cli = source / NITRO / "node_modules/.bin/nitro-ui"
    if cli.exists() and stamp.exists() and stamp.read_bytes() == lockfile.read_bytes():
        return

    # Only mark the cache usable once every workspace package has been copied or installed.
    stamp.unlink(missing_ok=True)
    installed = REPO / "node_modules/.pnpm/lock.yaml"
    if (
        installed.exists()
        and lockfile.read_bytes() == (REPO / "pnpm-lock.yaml").read_bytes()
        and lockfile_body(lockfile) == installed.read_text()
    ):
        say("Copying the checkout's installed dependencies into the build cache.")
        manifests = run(["git", "ls-files", "package.json", "*/package.json", ":!.repos"], cwd=source)
        for manifest in manifests.splitlines():
            relative = Path(manifest).parent / "node_modules"
            if (source / relative).exists():
                shutil.rmtree(source / relative)
            if (REPO / relative).is_dir():
                clone(REPO / relative, source / relative)
    else:
        step(
            "Installing dependencies for this ref.",
            ["vp", "env", "exec", "--node", node, "vp", "i", "--frozen-lockfile", "--filter", "@t3tools/mobile-nitro..."],
            source,
        )
    if not (source / VENDOR).exists() and (REPO / VENDOR).is_dir():
        clone(REPO / VENDOR, source / VENDOR)
    shutil.copyfile(lockfile, stamp)


def replace_once(text, pattern, replacement, what):
    updated, count = re.subn(pattern, replacement, text)
    if count != 1:
        raise Failure(f"The Xcode project changed: expected one {what}, found {count}. Update scripts/sanucode-phone.py.")
    return updated


def block(text, header, what, isa=r"\w+"):
    """Returns the span of the body of the `<id> /* <header> */ = { isa = <isa>; ... };` object."""
    start = re.search(r"\t\t\w+ /\* " + header + r" \*/ = \{\n(?=\t+isa = " + isa + ";)", text)
    if not start:
        raise Failure(f"The Xcode project changed: {what} is missing. Update scripts/sanucode-phone.py.")
    return start.end(), text.index("\n\t\t};\n", start.end())


def is_extension(text, dependency):
    """Says whether a PBXTargetDependency points at an app extension target."""
    match = re.search(r"\t\t" + dependency + r" /\* PBXTargetDependency \*/ = \{[^}]*?\btarget = (\w+) ", text)
    target = match and re.search(r"\t\t" + match.group(1) + r" /\* [^*]+ \*/ = \{\n\t+isa = PBXNativeTarget;.*?\n\t\t\};", text, re.S)
    if not target:
        raise Failure(f"The Xcode project changed: can't read target dependency {dependency}. Update scripts/sanucode-phone.py.")
    return 'productType = "com.apple.product-type.app-extension";' in target.group(0)


def patch_project(source):
    """Drops widget and share extensions and sets Sanu Code's bundle ID on the app's Release config."""
    path = source / PROJECT
    text = path.read_text()
    start, end = block(text, "ReactNitro", "the ReactNitro target", "PBXNativeTarget")
    target = text[start:end]
    target = replace_once(target, r"\n\t+\w+ /\* Embed Foundation Extensions \*/,", "", "extension embed phase")
    target = re.sub(
        r"\n\t+(\w+) /\* PBXTargetDependency \*/,",
        lambda match: "" if is_extension(text, match.group(1)) else match.group(0),
        target,
    )
    text = text[:start] + target + text[end:]
    start, end = block(text, r'Release configuration for PBXNativeTarget "ReactNitro"', "the app's Release configuration")
    release = text[start:end]
    release = replace_once(release, r"\bPRODUCT_BUNDLE_IDENTIFIER = [^;\n]*;", f"PRODUCT_BUNDLE_IDENTIFIER = {BUNDLE_ID};", "PRODUCT_BUNDLE_IDENTIFIER")
    path.write_text(text[:start] + release + text[end:])
    entitlements = source / NITRO / "ios/ReactNitro/ReactNitro.entitlements"
    entitlements.write_bytes(plistlib.dumps({
        "keychain-access-groups": ["$(AppIdentifierPrefix)$(PRODUCT_BUNDLE_IDENTIFIER)"]
    }))


def show_errors(since):
    lines = LOG.read_text(errors="replace").splitlines()[since:]
    errors = list(dict.fromkeys(line.strip() for line in lines if re.search(r"(?i)error:|ERR_PNPM|BUILD FAILED", line)))
    # A short error, such as pnpm's, explains itself in the lines after it.
    for line in errors[-15:] if len(errors) > 2 else errors + lines[-10:]:
        say(f"  {line[:300]}")


def step(message, command, cwd):
    say(message)
    since = len(LOG.read_text(errors="replace").splitlines())
    if run(command, cwd=cwd, logged=True):
        show_errors(since)
        raise Failure(f"{message.split('.')[0]} failed. The full log is {LOG}.")


def format_duration(seconds):
    total = max(1, round(seconds))
    minutes, secs = divmod(total, 60)
    return f"{minutes}m {secs}s" if minutes else f"{secs}s"


def main():
    parser = argparse.ArgumentParser(prog="sn phone", description="Build Sanu Code's mobile app and install it on your iPhone.")
    parser.add_argument("ref", nargs="?", help="branch, tag or commit to build (default: GitHub main)")
    parser.add_argument("--device", help="iPhone name or identifier, when several are connected")
    parser.add_argument("--team", help="Apple developer team ID, when Xcode has several")
    args = parser.parse_args()

    for tool in ("xcodebuild", "git", "vp"):
        if not shutil.which(tool):
            hint = {"xcodebuild": "Install Xcode.", "vp": "Install Vite+ from https://viteplus.dev."}
            raise Failure(f"{tool} is not installed. {hint.get(tool, '')}".strip())
    HOME.mkdir(exist_ok=True)
    lock = (HOME / "phone.lock").open("w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise Failure("Another sn phone is running.")
    LOG.write_text("")

    source = CACHE / "source"
    derived = CACHE / "derived"
    temp = Path(tempfile.mkdtemp(prefix="sanu-phone."))
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    signal.signal(signal.SIGHUP, lambda *_: sys.exit(129))
    started = time.monotonic()
    try:
        phone, phone_name = pick_phone(args.device, temp)
        require_unlocked(phone, phone_name, temp)
        team = signing_team(args.team)

        summary = sync_source(args.ref, source)
        say(f"Building {summary}.")
        node = json.loads((source / "package.json").read_text())["engines"]["node"]
        install_dependencies(source, node)
        patch_project(source)

        nitro = source / NITRO
        # The nitro-ui CLI runs on Bun and needs a newer one than many machines have installed.
        tools = ["vp", "env", "exec", "--node", node, "--package-manager", "bun@1"]
        step("Preparing native code.", [*tools, "vp", "run", "prepare:native"], nitro)
        app = derived / "Build/Products/Release-iphoneos/ReactNitro.app"
        cold = not (app / "Info.plist").exists()
        step(
            "Building the app. First build takes several minutes." if cold else "Building the app.",
            [
                *tools, "xcodebuild", "-project", "ios/ReactNitro.xcodeproj", "-scheme", "ReactNitro",
                "-configuration", "Release", "-destination", "generic/platform=iOS",
                "-derivedDataPath", str(derived), "-allowProvisioningUpdates",
                f"DEVELOPMENT_TEAM={team}",
                "DEBUG_INFORMATION_FORMAT=dwarf",
                "COMPILER_INDEX_STORE_ENABLE=NO",
                "build",
            ],
            nitro,
        )
        info = plistlib.loads((app / "Info.plist").read_bytes())
        if info.get("CFBundleIdentifier") != BUNDLE_ID:
            raise Failure(f"The built app is {info.get('CFBundleIdentifier')}, not {BUNDLE_ID}.")

        require_unlocked(phone, phone_name, temp, wait=True)
        say(f"Installing on {phone_name}.")
        try:
            devicectl(["device", "install", "app", "--device", phone, str(app)], temp)
        except Failure as error:
            raise Failure(f"Installing on {phone_name} failed: {error}")
        apps = devicectl(["device", "info", "apps", "--device", phone, "--bundle-id", BUNDLE_ID], temp).get("apps", [])
        version = info["CFBundleVersion"]
        if not apps or apps[0].get("bundleVersion") != version:
            raise Failure(f"{phone_name} does not report {BUNDLE_ID} build {version} after installing.")
        say(f"{phone_name} updated to {BUNDLE_ID} build {version} ({format_duration(time.monotonic() - started)}).")
        try:
            devicectl(["device", "process", "launch", "--device", phone, BUNDLE_ID], temp)
        except Failure as error:
            say(f"Installed, but could not open Sanu Code: {error}")
    finally:
        shutil.rmtree(temp, ignore_errors=True)


if __name__ == "__main__":
    try:
        main()
    except (Failure, OSError, ValueError, KeyError) as error:
        print(f"sn phone: {error}", file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(130)
