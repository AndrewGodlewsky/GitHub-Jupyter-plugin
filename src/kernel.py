# /// script
# requires-python = ">=3.12,<3.15"
# dependencies = ["notebook>=7.7,<8", "ipykernel>=7.4", "jupyter-client>=8.10", "matplotlib>=3.9", "pandas>=2.2", "ipywidgets>=8.1"]
# ///
"""Launch the official Notebook application, private to this canvas."""
import json
import os
from pathlib import Path
import sys
import threading

from notebook.app import JupyterNotebookApp
from traitlets.config import Config


def main():
    # Read secrets off the pipe, never from command line arguments or kernel env.
    options = json.loads(sys.stdin.buffer.readline())
    spec = Path(os.environ["JUPYTER_DATA_DIR"]) / "kernels" / "python3"
    spec.mkdir(parents=True)
    (spec / "kernel.json").write_text(json.dumps({
        "argv": [options.get("interpreter") or sys.executable, "-I", str(Path(__file__).with_name("step_kernel.py")), "-f", "{connection_file}"],
        "display_name": "Python 3 (.venv)" if options.get("interpreter") else "Python 3 (Copilot)", "language": "python",
        "metadata": {"supported_encryption": ["curve"], "debugger": True},
    }), encoding="utf-8")

    JupyterNotebookApp.load_other_extensions = False
    app = JupyterNotebookApp.initialize_server(argv=[
        "--no-browser", "--expose-app-in-browser", "--ServerApp.ip=127.0.0.1",
        "--ServerApp.port=0", "--ServerApp.port_retries=0",
        "--ServerApp.allow_remote_access=False", "--ServerApp.terminals_enabled=False",
        "--ServerApp.quit_button=False", "--ServerApp.open_browser=False",
        "--JupyterNotebookApp.custom_css=False", "--ServerApp.log_level=ERROR",
        "--KernelManager.transport_encryption=required",
    ], root_dir=options["directory"], base_url=options["base"],
       config=Config({
           "IdentityProvider": {"token": options["token"]},
           "KernelSpecManager": {"kernel_dirs": [str(spec.parent)]},
       }))

    def page_config(handler, config):
        config["token"] = ""
        config["fullMathjaxUrl"] = ""
        return config

    app.web_app.settings["page_config_hook"] = page_config

    def ready():
        # The OS chooses a free port at bind time.
        sock = next(iter(app.http_server._sockets.values()))
        print(json.dumps({"port": sock.getsockname()[1]}), flush=True)

    def watch_parent():
        sys.stdin.buffer.read()
        app.io_loop.add_callback(app.stop)

    app.io_loop.add_callback(ready)
    threading.Thread(target=watch_parent, daemon=True).start()
    app.start()


if __name__ == "__main__":
    main()
