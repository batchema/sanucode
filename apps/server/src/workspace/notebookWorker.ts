// Adapted from themeaningW/t3code@48ee797 (MIT, Copyright 2026 T3 Tools Inc.).
// Inline so source runs and packaged desktop builds launch the same worker without a Python install step.
export const notebookWorker = String.raw`
import json, queue, sys, threading
from jupyter_client import KernelManager
from jupyter_client.kernelspec import KernelSpecManager
from ipykernel.kernelspec import get_kernel_dict

# Use the selected interpreter even when a user-wide python3 spec points elsewhere.
manager = KernelManager(kernel_spec_manager=KernelSpecManager(kernel_dirs=[]))
manager.kernel_spec.argv = get_kernel_dict()["argv"]
manager.kernel_spec.env = {}
commands = queue.Queue()
stop = threading.Event()
closed = threading.Event()

def read_commands():
    try:
        for line in sys.stdin.buffer:
            if line == b"\n":
                stop.set()
            else:
                stop.clear()
                commands.put(json.loads(line))
    finally:
        closed.set()
        commands.put(None)

def run(code, silent=False):
    if not silent and stop.is_set():
        print('{"action":"cancelled"}', flush=True)
        return
    request = client.execute(code, allow_stdin=False, silent=silent, store_history=not silent)
    count, outputs, size = None, [], 0
    interrupted = False
    overflow = failed = False
    while not closed.is_set():
        if not silent and stop.is_set() and not interrupted:
            manager.interrupt_kernel()
            interrupted = True
        try:
            message = client.get_iopub_msg(timeout=0.25)
        except queue.Empty:
            if not manager.is_alive():
                raise RuntimeError("Kernel exited")
            continue
        if message["parent_header"].get("msg_id") != request:
            continue
        kind, content = message["msg_type"], message["content"]
        if kind == "status" and content["execution_state"] == "idle":
            break
        if kind == "execute_input":
            count = content["execution_count"]
        if kind == "clear_output":
            outputs.clear()
            size, overflow = 0, False
        if kind in ("stream", "error", "display_data", "execute_result"):
            failed |= kind == "error"
            if overflow:
                continue
            content.pop("transient", None)
            size += len(json.dumps(content))
            previous = outputs[-1] if outputs else {}
            if size > 240_000:
                overflow = True
            elif (kind == "stream" and previous.get("output_type") == "stream"
                  and previous["name"] == content["name"]):
                previous["text"] += content["text"]
            elif len(outputs) >= 99:
                overflow = True
            else:
                outputs.append(dict(content, output_type=kind))
    if closed.is_set():
        return
    while not closed.is_set():
        reply = client.get_shell_msg(timeout=10)
        if reply["parent_header"].get("msg_id") == request:
            count = reply["content"].get("execution_count", count)
            break
    if not silent:
        if overflow:
            outputs.append(dict(output_type="stream", name="stderr", text="[output truncated]"))
        result = dict(action="run", execution_count=count, outputs=outputs, failed=failed)
        print(json.dumps(result), flush=True)

threading.Thread(target=read_commands, daemon=True).start()
manager.start_kernel(stdout=sys.stderr, stderr=sys.stderr)
client = manager.client()
try:
    client.start_channels()
    client.wait_for_ready(timeout=30)
    if not closed.is_set():
        run("%matplotlib inline", silent=True)
        print("ready", flush=True)
    for code in iter(commands.get, None):
        if closed.is_set():
            break
        run(code)
finally:
    client.stop_channels()
    manager.shutdown_kernel(now=True)
`;
