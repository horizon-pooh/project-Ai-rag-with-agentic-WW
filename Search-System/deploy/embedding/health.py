import sys
from runtime import healthy, load_config

try:
    sys.exit(0 if healthy(load_config()) else 1)
except Exception:
    sys.exit(1)
