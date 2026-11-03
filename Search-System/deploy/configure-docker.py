"""Create new, external Compose settings; never edit application config or services."""
import argparse
import csv
import io
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "embedding"))
from runtime import load_config, verify_model


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--revision", required=True)
    parser.add_argument("--gpu-uuid", required=True)
    parser.add_argument("--config", default=str(Path.home() / "search-tool/config/api.docker.json"))
    parser.add_argument("--model", default=str(Path.home() / "ai/models/Qwen3-Embedding-0.6B-Q8_0.gguf"))
    parser.add_argument("--render-device", default="/dev/dri/renderD128")
    parser.add_argument("--card-device", default="/dev/dri/card1")
    parser.add_argument("--output", default=str(Path.home() / "search-tool/config/docker-stack.env"))
    args = parser.parse_args()
    if sys.platform != "linux" or os.getuid() == 0:
        raise ValueError("Run as the Linux config owner, not root")
    if not re.fullmatch(r"[0-9a-f]{40}", args.revision):
        raise ValueError("Full committed revision required")
    if not re.fullmatch(r"GPU-[0-9a-fA-F-]{36}", args.gpu_uuid):
        raise ValueError("Explicit GPU UUID required")
    config_path = Path(args.config).absolute()
    config = load_config(config_path)
    model_path = Path(args.model).resolve(strict=True)
    verify_model(config, model_path)
    info = os.lstat(config_path)
    # Paths go into dotenv, not a shell; disallow interpolation/quoting ambiguities.
    for path in (config_path, model_path):
        if not re.fullmatch(r"/[A-Za-z0-9_./-]+", str(path)):
            raise ValueError("Unsupported path characters")
    gpu = subprocess.run(["nvidia-smi", "--id=" + args.gpu_uuid,
                          "--query-gpu=pci.bus_id,name", "--format=csv,noheader"],
                         capture_output=True, text=True, timeout=15, check=True)
    rows = list(csv.reader(io.StringIO(gpu.stdout)))
    if len(rows) != 1 or len(rows[0]) != 2 or "GTX 1060" not in rows[0][1]:
        raise ValueError("GPU differs from the inspected server")
    bus = rows[0][0].strip().lower().replace("00000000:", "0000:")
    devices = []
    for path, pattern in [(args.render_device, r"/dev/dri/renderD[0-9]+"),
                          (args.card_device, r"/dev/dri/card[0-9]+")]:
        if not re.fullmatch(pattern, path) or not stat.S_ISCHR(os.stat(path).st_mode):
            raise ValueError("DRM device required")
        if (Path("/sys/class/drm") / Path(path).name / "device").resolve().name != bus:
            raise ValueError("DRM device does not match selected NVIDIA GPU")
        devices.append((path, os.stat(path).st_gid))
    output = Path(args.output).absolute()
    if output.parent.stat().st_uid != os.getuid() or output.parent.stat().st_mode & 0o077:
        raise ValueError("Private output directory required")
    values = {
        "SEARCH_API_IMAGE": "search-system-api:" + args.revision,
        "SEARCH_EMBEDDING_IMAGE": "search-system-embedding:" + args.revision,
        "SEARCH_API_CONFIG": str(config_path),
        "SEARCH_API_UID": str(info.st_uid), "SEARCH_API_GID": str(info.st_gid),
        "LLAMA_MODEL_FILE": str(model_path), "LLAMA_GPU_UUID": args.gpu_uuid,
        "LLAMA_RENDER_DEVICE": devices[0][0], "LLAMA_RENDER_GID": str(devices[0][1]),
        "LLAMA_CARD_DEVICE": devices[1][0], "LLAMA_VIDEO_GID": str(devices[1][1]),
    }
    fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as target:
        target.write("".join(k + "=" + v + "\n" for k, v in values.items()))
    print("Created external Compose settings; secrets were not printed; no services changed.")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("Docker configuration blocked: check Linux user, private config, checksum, GPU/DRM mapping and unused output path; no services changed.", file=sys.stderr)
        sys.exit(1)
