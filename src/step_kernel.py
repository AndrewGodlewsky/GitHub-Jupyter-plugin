"""Private IPython kernel entry point. No cell is submitted by the inspector."""
import ast
from itertools import islice
import os
import shutil
import sqlite3
import subprocess
import symtable
import sys
import types

from ipykernel.kernelapp import IPKernelApp


def show(value, depth=0):
    kind = type(value)
    result = {"type": kind.__name__[:80]}
    if kind is str or kind is bytes:
        result["value"] = repr(value[:200])[:400] + ("…" if len(value) > 200 else "")
    elif kind in (int, bool, float, complex, type(None)):
        result["value"] = str(value)[:200]
    elif kind in (list, tuple, dict, set):
        result["value"] = f"{len(value)} items"
        if depth == 0:
            pairs = value.items() if kind is dict else enumerate(value)
            result["children"] = [
                {"name": show(k, 1)["value"][:60], **show(v, 1)}
                for k, v in islice(pairs, 12)
            ]
    elif "pandas" in sys.modules and kind is getattr(sys.modules["pandas"], "DataFrame", None):
        result["value"] = f"{value.shape[0]} rows × {value.shape[1]} columns"
        if depth == 0:
            result["table"] = value.iloc[:8, :8].to_string(max_colwidth=35)[:3200]
    elif "numpy" in sys.modules and kind is getattr(sys.modules["numpy"], "ndarray", None):
        result["value"] = f"{value.shape} · {value.dtype}"
        if depth == 0:
            result["table"] = str(value.flat[:12])[:1000]
    else:
        result["value"] = "<" + result["type"] + ">"
        if depth == 0 and type(kind) is type and type(vars(kind).get("__dict__")) is types.GetSetDescriptorType:
            fields = object.__getattribute__(value, "__dict__")
            if type(fields) is dict:
                result["children"] = [{"name": str(k)[:60], **show(v, 1)}
                                      for k, v in islice(fields.items(), 12) if type(k) is str]
    return result


def watch(expr, namespace):
    # Restrict automatic watches to data lookups. No eval, properties or method calls.
    def read(node):
        if isinstance(node, ast.Name):
            return namespace[node.id]
        if isinstance(node, ast.Subscript):
            obj = read(node.value)
            key = ast.literal_eval(node.slice)
            if type(obj) in (dict, list, tuple, str) and type(key) in (str, int):
                return obj[key]
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "len":
            if len(node.args) == 1 and not node.keywords:
                obj = read(node.args[0])
                if type(obj) in (str, list, dict, tuple, set, bytes):
                    return len(obj)
        raise ValueError()
    return read(ast.parse(expr, mode="eval").body)


def dependencies(sources):
    if len(sources) > 500 or sum(map(len, sources)) > 500000:
        raise ValueError("too large")
    providers, parents, uncertain = {}, [], []
    for i, source in enumerate(sources):
        reads, writes = set(), set()
        if source.startswith("%%sql\n"):
            reads.add("$sqlite")
            writes.add("$sqlite")
        elif source.startswith("%%"):
            pass  # External commands use independent processes.
        else:
            try:
                table = symtable.symtable(source, "<cell>", "exec")
                for symbol in table.get_symbols():
                    if symbol.is_assigned() or symbol.is_imported() or symbol.is_namespace():
                        writes.add(symbol.get_name())
                stack = [table]
                while stack:
                    scope = stack.pop()
                    stack.extend(scope.get_children())
                    reads.update(s.get_name() for s in scope.get_symbols()
                                 if s.is_referenced() and (scope is table or s.is_global()))
                for node in ast.walk(ast.parse(source)):
                    if isinstance(node, ast.AugAssign) and isinstance(node.target, ast.Name):
                        reads.add(node.target.id)
                    if isinstance(node, ast.ImportFrom) and any(a.name == "*" for a in node.names):
                        uncertain.append(i)
                    if isinstance(node, (ast.Subscript, ast.Attribute)) and isinstance(node.ctx, ast.Store):
                        if isinstance(node.value, ast.Name):
                            writes.add(node.value.id)
                    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                        if isinstance(node.func.value, ast.Name) and node.func.attr in (
                            "append", "extend", "update", "clear", "add", "remove", "sort", "insert", "pop"
                        ):
                            writes.add(node.func.value.id)
            except (SyntaxError, ValueError, RecursionError):
                uncertain.append(i)
        parents.append(sorted({providers[name] for name in reads if name in providers}))
        providers.update(dict.fromkeys(writes, i))
    return {"parents": parents, "uncertain": uncertain}


def install(app):
    shell = app.shell
    db = sqlite3.connect(":memory:", check_same_thread=False)

    def inspect(comm, msg):
        try:
            data = msg["content"]["data"]
            if data.get("op") == "dependencies":
                comm.send(dependencies(data["sources"]))
                return
            ns = shell.user_ns
            names = [k for k in ns if type(k) is str and not k.startswith("_") and
                     k not in ("In", "Out", "get_ipython", "exit", "quit", "open")]
            def entry(name, pinned):
                try:
                    return {"name": name, **show(watch(name, ns) if pinned else ns[name])}
                except Exception:
                    return {"name": name, "type": "—", "value": "Unavailable"}
            comm.send({"variables": [entry(k, False) for k in names[:100]],
                       "watches": [entry(k, True) for k in data.get("watches", [])[:20]],
                       "total": len(names)})
        except Exception:
            comm.send({"error": "Could not inspect this request. Check size and syntax."})
        finally:
            comm.close()

    app.kernel.comm_manager.register_target("copilot_jupyter", inspect)

    def sql(line, cell):
        statement = ""
        for char in cell + "\n;":
            statement += char
            if char == ";" and sqlite3.complete_statement(statement):
                cursor = db.execute(statement)
                statement = ""
                if cursor.description:
                    print(" | ".join(col[0] for col in cursor.description))
                    for row in cursor.fetchmany(100):
                        print(" | ".join(str(v)[:500] for v in row))
        if statement.strip():
            raise ValueError("Incomplete SQL statement")

    shell.register_magic_function(sql, "cell", "sql")

    def register(name, options, args):
        def run(line, cell):
            binary = next((p for exe in options if (p := shutil.which(exe)) and
                           os.path.isabs(p)), None)
            if not binary:
                raise RuntimeError("Install " + options[0] + " on PATH and restart the canvas.")
            child = subprocess.Popen([binary, *args], stdin=subprocess.PIPE, text=True,
                                     encoding="utf-8", stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            try:
                output, _ = child.communicate(cell + "\n\n", timeout=60)
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait()
            print(output, end="")
            if child.returncode:
                raise RuntimeError(f"{name} returned exit code {child.returncode}")
        shell.register_magic_function(run, "cell", name)

    register("jsnode", ["node"], ["--input-type=module", "-"])
    register("typescript", ["node"], ["--input-type=module-typescript", "-"])
    register("powershell", ["pwsh", "powershell"], ["-NoProfile", "-NonInteractive", "-Command", "-"])


if __name__ == "__main__":
    app = IPKernelApp.instance()
    app.initialize()
    install(app)
    app.start()
