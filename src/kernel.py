# /// script
# requires-python = ">=3.12,<3.15"
# dependencies = ["ipykernel>=7.4", "jupyter-client>=8.10", "matplotlib>=3.9", "pandas>=2.2"]
# ///
"""Private JSON-lines bridge. The Python kernel has its own process and sockets."""
import json
import os
import queue
import sys
import threading
import time

from jupyter_client import KernelManager
from jupyter_client.kernelspec import KernelSpec, KernelSpecManager


class LocalPython(KernelSpecManager):
    def get_kernel_spec(self, kernel_name):
        return KernelSpec(
            argv=[sys.executable, "-I", "-m", "ipykernel_launcher", "-f", "{connection_file}"],
            display_name="Python 3", language="python", metadata={"supported_encryption": ["curve"]},
        )


def send(**event):
    print(json.dumps(event, ensure_ascii=True), flush=True)


def execute(manager, client, source, closing):
    request = client.execute(source, allow_stdin=False, stop_on_error=True)
    deadline = time.monotonic() + 300
    size = 0
    count = None
    while time.monotonic() < deadline:
        if closing.is_set():
            return
        try:
            message = client.get_iopub_msg(timeout=1)
        except queue.Empty:
            if not manager.is_alive():
                raise RuntimeError("The Python kernel exited. Run again to start a new kernel.")
            continue
        if message["parent_header"].get("msg_id") != request:
            continue
        kind, body = message["msg_type"], message["content"]
        if kind == "status" and body["execution_state"] == "idle":
            # Drain the matching shell reply so long sessions don't accumulate messages.
            while True:
                reply = client.get_shell_msg(timeout=5)
                if reply["parent_header"].get("msg_id") == request:
                    send(done=True, count=count, failed=reply["content"]["status"] != "ok")
                    return
        if kind == "execute_input":
            count = body["execution_count"]
            send(count=count)
        if kind == "clear_output":
            send(clear=True, wait=body.get("wait", False))
        if kind == "stream":
            output = dict(output_type=kind, name=body["name"], text=body["text"])
        elif kind == "error":
            output = dict(output_type=kind, ename=body["ename"], evalue=body["evalue"],
                          traceback=body["traceback"])
        elif kind in ("display_data", "execute_result"):
            data = {k: v for k, v in body["data"].items()
                    if k in ("text/plain", "image/png", "image/jpeg") and isinstance(v, str)}
            if not data:
                data = {"text/plain": "[Unsupported rich output]"}
            output = dict(output_type=kind, data=data, metadata={})
            if kind == "execute_result":
                output["execution_count"] = body["execution_count"]
        else:
            continue
        if size < 2_000_000:
            size += len(json.dumps(output))
            if size >= 2_000_000:
                output = dict(output_type="stream", name="stderr", text="\n[Output limit reached]\n")
            send(output=output)
    raise TimeoutError("Five-minute cell limit reached. Kernel reset.")


def main():
    manager = KernelManager(kernel_name="python3", kernel_spec_manager=LocalPython(),
                            transport_encryption="required")
    commands = queue.Queue()
    closing = threading.Event()

    def read_input():
        try:
            for line in sys.stdin.buffer:
                command = json.loads(line)
                if "source" in command:
                    commands.put(command["source"])
                elif command.get("interrupt") and manager.has_kernel:
                    manager.interrupt_kernel()
        finally:
            closing.set()
            commands.put(None)

    threading.Thread(target=read_input, daemon=True).start()
    client = None
    try:
        # Keep user code, file descriptors and kernel stdout away from the bridge.
        manager.start_kernel(cwd=sys.argv[1], stdout=sys.stderr, stderr=sys.stderr,
                             env={**os.environ, "MPLBACKEND": "module://matplotlib_inline.backend_inline"})
        client = manager.blocking_client()
        client.start_channels()
        client.wait_for_ready(timeout=45)
        send(ready=True)
        while not closing.is_set():
            source = commands.get()
            if source is None:
                break
            execute(manager, client, source, closing)
    finally:
        if client:
            client.stop_channels()
        if manager.has_kernel:
            manager.shutdown_kernel(now=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        send(fatal=str(error) or type(error).__name__)
        sys.exit(1)
