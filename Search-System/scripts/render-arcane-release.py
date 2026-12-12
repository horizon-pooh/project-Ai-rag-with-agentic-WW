"""Render a pull-only Arcane manifest from normalized Compose JSON."""

import argparse
import json
import os
import re
import sys


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("project", choices=("search-system", "search-console"))
    parser.add_argument("revision")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.revision):
        parser.error("Expected a full Git commit SHA")

    compose = json.load(sys.stdin)
    packages = {
        "search-system": {"api": "search-system"},
        "search-console": {
            "api": "search-console-api",
            "worker": "search-console-api",
            "frontend": "search-console-frontend",
            "migration": "search-console-migration",
        },
    }[args.project]
    if compose["name"] != args.project or set(compose["services"]) != packages.keys():
        parser.error("Unexpected Compose project or services")

    for name, package in packages.items():
        service = compose["services"][name]
        digest = os.environ[package.upper().replace("-", "_") + "_DIGEST"]
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
            parser.error(f"Invalid registry digest for {package}")
        service.pop("build", None)
        service["image"] = f"ghcr.io/horizon-pooh/{package}@{digest}"
        service["pull_policy"] = "missing"

    compose["x-search-release"] = args.revision
    print(json.dumps(compose, ensure_ascii=False, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
