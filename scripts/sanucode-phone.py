"""Builds Sanu Code's Nitro app (apps/mobile-nitro) for release and installs it over the copy on an iPhone.

Run it through `sn phone`. Personal values (the phone, the signing team) are found at run time and
never written to the repository.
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
LOG = HOME / "phone.log"
NITRO = Path("apps/mobile-nitro")
PROJECT = NITRO / "ios/ReactNitro.xcodeproj/project.pbxproj"
ENTITLEMENTS = NITRO / "ios/ReactNitro/ReactNitro.entitlements"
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
    # Phones usually lock during the build, so wait rather than throw the build away.
    say(f"Unlock {phone_name} to install. Waiting up to 10 minutes.")
    deadline = time.time() + 600
    while locked():
        if time.time() > deadline:
            raise Failure(f"{phone_name} stayed locked, so nothing was installed.")
        time.sleep(2)


def installed_build(phone, temp):
    apps = devicectl(["device", "info", "apps", "--device", phone, "--bundle-id", BUNDLE_ID], temp).get("apps", [])
    return apps[0].get("bundleVersion") if apps else None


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


def export_source(ref, temp):
    """Writes the ref's files, without the vendored .repos, to temp/source and describes the commit."""
    source = temp / "source"
    source.mkdir()
    git_dir = REPO
    commit = None
    label = ref
    if ref is not None:
        verify = subprocess.run(
            ["git", "-C", str(REPO), "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}"],
            capture_output=True,
            text=True,
        )
        commit = verify.stdout.strip() or None
    if commit is None:
        label = f"GitHub {ref or 'main'}"
        ref = ref or "main"
        git_dir = temp / "clone"
        if run(["git", "clone", "--depth", "1", "--no-checkout", "--single-branch", "--branch", ref, GITHUB, str(git_dir)], logged=True):
            raise Failure(f"{ref} is neither a commit in {REPO} nor a branch or tag on GitHub.")
        commit = "HEAD"
    summary = run(["git", "-C", str(git_dir), "log", "-1", "--format=%h %s", commit]).strip()
    archive = subprocess.Popen(["git", "-C", str(git_dir), "archive", commit, "--", ".", ":!.repos"], stdout=subprocess.PIPE)
    extracted = subprocess.run(["tar", "-x", "-C", str(source)], stdin=archive.stdout)
    archive.stdout.close()
    if archive.wait() or extracted.returncode:
        raise Failure(f"Could not export {ref}.")
    shutil.rmtree(temp / "clone", ignore_errors=True)
    return source, f"{label} at {summary}"


def clone(source, destination):
    """Makes an APFS copy-on-write clone of a whole directory in one call."""
    if ctypes.CDLL(None, use_errno=True).clonefile(os.fsencode(source), os.fsencode(destination), 0):
        shutil.copytree(source, destination, symlinks=True)


def lockfile_body(path):
    text = path.read_text()
    return text.split("\n---\n", 1)[1] if "\n---\n" in text else text


def install_dependencies(source, node):
    installed = REPO / "node_modules/.pnpm/lock.yaml"
    ours = source / "pnpm-lock.yaml"
    if installed.exists() and ours.read_text() == (REPO / "pnpm-lock.yaml").read_text() and lockfile_body(ours) == installed.read_text():
        say("Reusing the checkout's installed dependencies.")
        packages = []
        for directory, children, files in os.walk(source):
            children[:] = [child for child in children if child != "node_modules"]
            if "package.json" in files:
                packages.append(Path(directory).relative_to(source) / "node_modules")
        for relative in packages:
            if (REPO / relative).is_dir():
                clone(REPO / relative, source / relative)
    else:
        step(
            "Installing dependencies, because the checkout's don't match this ref's lockfile.",
            ["vp", "env", "exec", "--node", node, "vp", "i", "--frozen-lockfile", "--filter", "@t3tools/mobile-nitro..."],
            source,
        )
    # vendor.sh refetches the Markdown sources only when its stamp differs from the ref's archive.
    if (REPO / VENDOR).is_dir():
        clone(REPO / VENDOR, source / VENDOR)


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


def edit_project(source, team, build):
    """Signs the app target's Release build as Sanu Code and leaves out the widget and share extensions,
    whose App Group and capabilities need provisioning the personal app doesn't have."""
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
    for key, value in (("PRODUCT_BUNDLE_IDENTIFIER", BUNDLE_ID), ("DEVELOPMENT_TEAM", team), ("CURRENT_PROJECT_VERSION", build)):
        release = replace_once(release, rf"\b{key} = [^;\n]*;", f"{key} = {value};", key)
    path.write_text(text[:start] + release + text[end:])
    entitlements = plistlib.loads((source / ENTITLEMENTS).read_bytes())
    if "keychain-access-groups" not in entitlements:
        raise Failure("The app's entitlements no longer have keychain-access-groups. Update scripts/sanucode-phone.py.")
    (source / ENTITLEMENTS).write_bytes(plistlib.dumps({"keychain-access-groups": entitlements["keychain-access-groups"]}))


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
        raise Failure(f"{message.split(',')[0].rstrip('.')} failed. The full log is {LOG}.")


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
    node = json.loads((REPO / "package.json").read_text())["engines"]["node"]

    temp = Path(tempfile.mkdtemp(prefix="sanu-phone-build."))
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    signal.signal(signal.SIGHUP, lambda *_: sys.exit(129))
    started = time.time()
    try:
        phone, phone_name = pick_phone(args.device, temp)
        require_unlocked(phone, phone_name, temp)
        current = installed_build(phone, temp)
        if current is not None and not current.isdigit():
            raise Failure(f"Sanu Code on {phone_name} has build {current!r}, which isn't a number.")
        build = str(int(current) + 1) if current else "1"
        team = signing_team(args.team)
        say(f"{phone_name} has build {current}. Building {build}." if current else f"Sanu Code isn't on {phone_name} yet. Building 1.")

        source, summary = export_source(args.ref, temp)
        say(f"Building {summary}.")
        install_dependencies(source, node)
        edit_project(source, team, build)
        nitro = source / NITRO
        # The nitro-ui CLI runs on Bun and needs a newer one than many machines have installed.
        tools = ["vp", "env", "exec", "--node", node, "--package-manager", "bun@1"]
        step("Preparing native code.", [*tools, "vp", "run", "prepare:native"], nitro)
        step(
            "Building the app. This takes several minutes.",
            [
                *tools, "xcodebuild", "-project", "ios/ReactNitro.xcodeproj", "-scheme", "ReactNitro",
                "-configuration", "Release", "-destination", "generic/platform=iOS",
                "-derivedDataPath", str(temp / "derived"), "-skipPackageUpdates", "-allowProvisioningUpdates", "build",
            ],
            nitro,
        )
        app = temp / "derived/Build/Products/Release-iphoneos/ReactNitro.app"
        info = plistlib.loads((app / "Info.plist").read_bytes())
        if (info.get("CFBundleIdentifier"), info.get("CFBundleVersion")) != (BUNDLE_ID, build):
            raise Failure(f"The build is {info.get('CFBundleIdentifier')} {info.get('CFBundleVersion')}, not {BUNDLE_ID} {build}.")

        require_unlocked(phone, phone_name, temp, wait=True)
        say(f"Installing on {phone_name}.")
        try:
            devicectl(["device", "install", "app", "--device", phone, str(app)], temp)
        except Failure as error:
            raise Failure(f"Installing on {phone_name} failed: {error}")
        installed = installed_build(phone, temp)
        if installed != build:
            raise Failure(f"{phone_name} reports build {installed} of {BUNDLE_ID} after installing {build}.")
        minutes = round((time.time() - started) / 60)
        say(f"{phone_name} now has {BUNDLE_ID} build {installed} ({minutes} min).")
    finally:
        shutil.rmtree(temp, ignore_errors=True)
        # Swift Package Manager leaves lock files named after the derived data path.
        for leftover in Path(tempfile.gettempdir()).glob(os.path.realpath(temp).replace("/", "_") + "_*"):
            leftover.unlink(missing_ok=True)


if __name__ == "__main__":
    try:
        main()
    except Failure as error:
        print(f"sn phone: {error}", file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(130)
