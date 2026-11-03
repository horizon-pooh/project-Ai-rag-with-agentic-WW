import json
import os
import sys
from runtime import (BINARY, load_config, private_key_file, require_free_port,
                     server_command, verify_model, verify_runtime)


def main():
    if sys.argv[1:] not in ([], ["--check"]):
        raise ValueError("Unexpected arguments")
    check_only = sys.argv[1:] == ["--check"]
    config = load_config()
    if not check_only:
        require_free_port()
    verify_model(config)
    verify_runtime()
    if check_only:
        print(json.dumps({"status": "embedding_container_ready", "model_started": False}))
        return
    key_file = private_key_file(config)
    environment = {k: v for k, v in os.environ.items() if not k.startswith("LLAMA_")}
    os.execve(BINARY, server_command(config, key_file), environment)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print(json.dumps({"status": "embedding_start_blocked",
                          "message": "Check private config, model checksum, pinned runtime, Vulkan GPU and port 8081; secrets are not logged."}), file=sys.stderr)
        sys.exit(1)
