import os
import time


def snapshot():
    result = {"timestamp": time.time(), "platform": os.uname().sysname if hasattr(os, "uname") else "unknown"}
    try:
        with open("/proc/meminfo", encoding="ascii") as f:
            values = {}
            for line in f:
                key, val = line.split(":", 1)
                if key in ("MemTotal", "MemAvailable"):
                    values[key] = int(val.strip().split()[0])
        total = values.get("MemTotal")
        available = values.get("MemAvailable")
        if total and available is not None:
            result["ram_total_mb"] = round(total / 1024)
            result["ram_used_mb"] = round((total - available) / 1024)
    except (OSError, ValueError):
        pass
    try:
        with open("/proc/loadavg", encoding="ascii") as f:
            result["load_average"] = f.read().split()[:3]
    except OSError:
        pass
    return result
