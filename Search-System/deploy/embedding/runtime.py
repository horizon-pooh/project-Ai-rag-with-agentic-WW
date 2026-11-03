"""Deployment checks only. Search behavior and the registered profile stay unchanged."""
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import tempfile
import urllib.error
import urllib.request

REVISION = "d8d92973c8c21bb4dd5d592f0fec26fe2cd1e654"
VERSION = "b11753-d8d92973c"
ARTIFACT = "Qwen3-Embedding-0.6B-Q8_0.gguf"
MODEL = Path("/models") / ARTIFACT
CONFIG = "/run/search-config/api.json"
BINARY = "/app/llama-server"


def load_config(path=CONFIG):
    info = os.lstat(path)
    if not stat.S_ISREG(info.st_mode) or info.st_size > 65536:
        raise ValueError("Private regular configuration required")
    if info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Configuration owner/permissions mismatch")
    config = json.loads(Path(path).read_text())
    required = {
        "NODE_ENV": "production", "HOST": "100.116.20.59", "PORT": "3100",
        "EMBEDDING_PROVIDER": "llama_cpp",
        "EMBEDDING_BASE_URL": "http://127.0.0.1:8081/v1",
        "EMBEDDING_RUNTIME_VERSION": VERSION, "EMBEDDING_ARTIFACT": ARTIFACT,
        "EMBEDDING_DIMENSIONS": "1024", "EMBEDDING_CONTEXT_TOKENS": "2048",
        "EMBEDDING_POOLING": "last", "EMBEDDING_NORMALIZATION": "server_l2",
    }
    if not isinstance(config, dict) or any(config.get(k) != v for k, v in required.items()):
        raise ValueError("Registered deployment profile mismatch")
    model = config.get("EMBEDDING_MODEL")
    if not isinstance(model, str) or not model or len(model) > 500 or re.search(r"[\x00-\x1f,]", model):
        raise ValueError("Invalid model alias")
    if not re.fullmatch(r"[0-9a-f]{64}", config.get("EMBEDDING_ARTIFACT_SHA256", "")):
        raise ValueError("Model checksum required")
    key = config.get("LLAMA_EMBEDDING_API_KEY", "")
    if not isinstance(key, str) or (key and not re.fullmatch(r"[!-~]{1,512}", key)):
        raise ValueError("Invalid optional key")
    return config


def verify_model(config, path=MODEL):
    if not Path(path).is_file():
        raise ValueError("Model file required")
    with open(path, "rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    if digest != config["EMBEDDING_ARTIFACT_SHA256"]:
        raise ValueError("Model checksum mismatch")


def verify_runtime(binary=BINARY):
    result = subprocess.run([binary, "--version"], capture_output=True, text=True, timeout=15, check=True)
    if not re.search(r"\b11753\b[^\n]*\bd8d92973c\b", result.stdout + result.stderr):
        raise ValueError("Runtime version mismatch")
    result = subprocess.run([binary, "--list-devices"], capture_output=True, text=True, timeout=15, check=True)
    if not re.search(r"(?m)^\s*Vulkan0:\s+\S+", result.stdout + result.stderr):
        raise ValueError("Vulkan GPU unavailable; CPU fallback is not accepted")


def require_free_port(port=8081):
    # Do not kill, adopt or report a running host model as this container's process.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", port))


def server_command(config, key_file=None, binary=BINARY, model=MODEL):
    command = [binary, "-m", str(model), "--alias", config["EMBEDDING_MODEL"],
               "--embedding", "--pooling", "last", "--embd-normalize", "2",
               "--host", "127.0.0.1", "--port", "8081", "--device", "Vulkan0",
               "-ngl", "99", "-c", "2048", "--log-verbosity", "2"]
    if config.get("LLAMA_EMBEDDING_API_KEY"):
        if not key_file:
            raise ValueError("Private key file required")
        command += ["--api-key-file", str(key_file)]
    return command


def private_key_file(config, directory="/run/embedding"):
    if not config.get("LLAMA_EMBEDDING_API_KEY"):
        return None
    private = Path(tempfile.mkdtemp(prefix="auth-", dir=directory))
    path = private / "api-key"
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as target:
        target.write(config["LLAMA_EMBEDDING_API_KEY"] + "\n")
    return path


def healthy(config, url="http://127.0.0.1:8081/health"):
    headers = {}
    if config.get("LLAMA_EMBEDDING_API_KEY"):
        headers["Authorization"] = "Bearer " + config["LLAMA_EMBEDDING_API_KEY"]
    # Ignore proxy environment variables and never follow redirects.
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        with opener.open(urllib.request.Request(url, headers=headers), timeout=3) as response:
            body = response.read(8193)
            return response.status == 200 and len(body) <= 8192 and json.loads(body).get("status") == "ok"
    except urllib.error.HTTPError as error:
        error.close()
        return False
