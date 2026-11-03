import contextlib
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import importlib.util
import json
import os
from pathlib import Path
import socket
import stat
import subprocess
from types import SimpleNamespace
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

DEPLOY = Path(__file__).resolve().parents[2] / "deploy" / "embedding"
sys.path.insert(0, str(DEPLOY))
import runtime
import start

spec = importlib.util.spec_from_file_location("configure_docker", DEPLOY.parent / "configure-docker.py")
configure = importlib.util.module_from_spec(spec)
spec.loader.exec_module(configure)


def fixture():
    return {
        "NODE_ENV": "production", "HOST": "100.116.20.59", "PORT": "3100",
        "EMBEDDING_PROVIDER": "llama_cpp", "EMBEDDING_BASE_URL": "http://127.0.0.1:8081/v1",
        "EMBEDDING_RUNTIME_VERSION": runtime.VERSION, "EMBEDDING_ARTIFACT": runtime.ARTIFACT,
        "EMBEDDING_DIMENSIONS": "1024", "EMBEDDING_CONTEXT_TOKENS": "2048",
        "EMBEDDING_POOLING": "last", "EMBEDDING_NORMALIZATION": "server_l2",
        "EMBEDDING_MODEL": "/home/antonius/ai/models/" + runtime.ARTIFACT,
        "EMBEDDING_ARTIFACT_SHA256": hashlib.sha256(b"fixture-model").hexdigest(),
        "LLAMA_EMBEDDING_API_KEY": "private-fixture-key",
    }


class EmbeddingDeployment(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.config = self.directory / "api.json"
        self.config.write_text(json.dumps(fixture()))
        self.config.chmod(0o600)

    def test_private_config_and_exact_profile(self):
        self.assertEqual(runtime.load_config(self.config), fixture())
        for key, value in [("PORT", "3000"), ("HOST", "0.0.0.0"),
                           ("EMBEDDING_RUNTIME_VERSION", "new-runtime"),
                           ("EMBEDDING_DIMENSIONS", "512"), ("EMBEDDING_CONTEXT_TOKENS", "4096"),
                           ("EMBEDDING_ARTIFACT_SHA256", ""), ("LLAMA_EMBEDDING_API_KEY", "key\nother"),
                           ("EMBEDDING_MODEL", "first,second")]:
            with self.subTest(key=key):
                self.config.write_text(json.dumps({**fixture(), key: value}))
                with self.assertRaises(ValueError):
                    runtime.load_config(self.config)

    def test_missing_symlink_readable_or_wrong_owner_config_rejected(self):
        with self.assertRaises(FileNotFoundError):
            runtime.load_config(self.directory / "missing")
        link = self.directory / "link"
        link.symlink_to(self.config)
        with self.assertRaises(ValueError):
            runtime.load_config(link)
        self.config.chmod(0o644)
        with self.assertRaises(ValueError):
            runtime.load_config(self.config)
        self.config.chmod(0o600)
        with patch.object(runtime.os, "getuid", return_value=os.getuid() + 1):
            with self.assertRaises(ValueError):
                runtime.load_config(self.config)

    def test_checksum_mismatch_blocks_before_model_launch(self):
        model = self.directory / "model.gguf"
        model.write_bytes(b"fixture-model")
        runtime.verify_model(fixture(), model)
        model.write_bytes(b"changed-model")
        with self.assertRaises(ValueError):
            runtime.verify_model(fixture(), model)

    def test_version_and_real_vulkan_enumeration_required(self):
        binary = self.directory / "llama-server"
        def executable(version, devices):
            binary.write_text("#!/bin/sh\nif [ \"$1\" = --version ]; then\n"
                              "printf '%s\\n' '" + version + "'\nelse\n"
                              "printf '%s\\n' '" + devices + "'\nfi\n")
            binary.chmod(0o700)
        executable("version: 0.7.0-dev (build 11753, commit d8d92973c)", "Vulkan0: GTX 1060")
        runtime.verify_runtime(str(binary))
        executable("version: 0.7.0-dev (build 11754, commit aaaaaaaaa)", "Vulkan0: GTX 1060")
        with self.assertRaises(ValueError):
            runtime.verify_runtime(str(binary))
        executable("version: 0.7.0-dev (build 11753, commit d8d92973c)", "CPU only")
        with self.assertRaises(ValueError):
            runtime.verify_runtime(str(binary))

    def test_occupied_port_preserves_listener(self):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            with self.assertRaises(OSError):
                runtime.require_free_port(listener.getsockname()[1])
            self.assertGreater(listener.fileno(), -1)

    def test_same_model_identity_and_private_optional_auth(self):
        config = fixture()
        key = runtime.private_key_file(config, self.directory)
        self.assertEqual(key.stat().st_mode & 0o777, 0o600)
        self.assertEqual(key.parent.stat().st_mode & 0o777, 0o700)
        command = runtime.server_command(config, key)
        self.assertEqual(command[command.index("--alias") + 1], config["EMBEDDING_MODEL"])
        self.assertEqual(command[command.index("--host") + 1], "127.0.0.1")
        self.assertEqual(command[command.index("--device") + 1], "Vulkan0")
        self.assertNotIn(config["LLAMA_EMBEDDING_API_KEY"], " ".join(command))
        self.assertEqual(key.read_text().strip(), config["LLAMA_EMBEDDING_API_KEY"])
        with self.assertRaises(ValueError):
            runtime.server_command(config)
        del config["LLAMA_EMBEDDING_API_KEY"]
        self.assertIsNone(runtime.private_key_file(config, self.directory))
        self.assertNotIn("--api-key-file", runtime.server_command(config))

    def test_check_only_never_starts_model_or_requires_free_production_port(self):
        with patch.object(sys, "argv", ["start.py", "--check"]), \
             patch.object(start, "load_config", return_value=fixture()), \
             patch.object(start, "require_free_port") as port, \
             patch.object(start, "verify_model") as model, \
             patch.object(start, "verify_runtime") as version, \
             patch.object(start.os, "execve") as execute, \
             contextlib.redirect_stdout(io.StringIO()) as output:
            start.main()
            port.assert_not_called()
            execute.assert_not_called()
            model.assert_called_once()
            version.assert_called_once()
            self.assertFalse(json.loads(output.getvalue())["model_started"])

    def test_exec_cleans_inherited_llama_flags_and_preserves_signal_delivery(self):
        with patch.object(sys, "argv", ["start.py"]), \
             patch.object(start, "load_config", return_value=fixture()), \
             patch.object(start, "require_free_port"), patch.object(start, "verify_model"), \
             patch.object(start, "verify_runtime"), \
             patch.object(start, "private_key_file", return_value="/run/private/key"), \
             patch.dict(os.environ, {"LLAMA_ARG_HOST": "0.0.0.0", "NVIDIA_DRIVER_CAPABILITIES": "graphics,utility"}), \
             patch.object(start.os, "execve") as execute:
            start.main()
            binary, command, environment = execute.call_args.args
            self.assertEqual(binary, runtime.BINARY)
            self.assertNotIn("LLAMA_ARG_HOST", environment)
            self.assertEqual(environment["NVIDIA_DRIVER_CAPABILITIES"], "graphics,utility")
            self.assertNotIn(fixture()["LLAMA_EMBEDDING_API_KEY"], " ".join(command))

    def configure_fixture(self, bus="0000:29:00.0"):
        model = self.directory / "model.gguf"
        model.write_bytes(b"fixture-model")
        output = self.directory / "stack.env"
        arguments = ["configure-docker.py", "--revision", "a" * 40,
                     "--gpu-uuid", "GPU-00000000-0000-0000-0000-000000000000",
                     "--config", str(self.config), "--model", str(model), "--output", str(output)]
        real_stat, real_resolve = os.stat, Path.resolve
        def fake_stat(path, *args, **kwargs):
            if str(path) in ["/dev/dri/renderD128", "/dev/dri/card1"]:
                return SimpleNamespace(st_mode=stat.S_IFCHR | 0o660,
                                       st_gid=109 if "render" in str(path) else 44)
            return real_stat(path, *args, **kwargs)
        def fake_resolve(path, *args, **kwargs):
            if str(path).startswith("/sys/class/drm/"):
                return Path("/sys/devices") / bus
            return real_resolve(path, *args, **kwargs)
        stack = contextlib.ExitStack()
        stack.enter_context(patch.object(sys, "argv", arguments))
        stack.enter_context(patch.object(sys, "platform", "linux"))
        stack.enter_context(patch.object(os, "stat", side_effect=fake_stat))
        stack.enter_context(patch.object(Path, "resolve", fake_resolve))
        stack.enter_context(patch.object(subprocess, "run", return_value=subprocess.CompletedProcess(
            [], 0, "00000000:29:00.0, NVIDIA GeForce GTX 1060 3GB\n", "")))
        stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        self.addCleanup(stack.close)
        return output

    def test_metadata_contains_no_secrets_and_never_overwrites_existing_settings(self):
        output = self.configure_fixture()
        configure.main()
        original = output.read_text()
        self.assertEqual(output.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(fixture()["LLAMA_EMBEDDING_API_KEY"], original)
        self.assertIn("LLAMA_RENDER_GID=109\n", original)
        with self.assertRaises(FileExistsError):
            configure.main()
        self.assertEqual(output.read_text(), original)

    def test_metadata_rejects_drm_node_for_a_different_gpu(self):
        output = self.configure_fixture(bus="0000:30:00.0")
        with self.assertRaises(ValueError):
            configure.main()
        self.assertFalse(output.exists())

    def test_readiness_checks_bounded_json_and_rejects_redirects(self):
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.server.auth = self.headers.get("Authorization")
                self.send_response(302 if self.path == "/redirect" else 200)
                if self.path == "/redirect":
                    self.send_header("Location", "/health")
                self.end_headers()
                self.wfile.write(b" " * 9000 if self.path == "/large" else b'{"status":"ok"}')
            def log_message(self, *args):
                pass
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base = "http://127.0.0.1:" + str(server.server_port)
            self.assertTrue(runtime.healthy(fixture(), base + "/health"))
            self.assertEqual(server.auth, "Bearer " + fixture()["LLAMA_EMBEDDING_API_KEY"])
            self.assertFalse(runtime.healthy(fixture(), base + "/large"))
            self.assertFalse(runtime.healthy(fixture(), base + "/redirect"))
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


if __name__ == "__main__":
    unittest.main()
