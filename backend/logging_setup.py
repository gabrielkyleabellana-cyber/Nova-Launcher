import logging
import os
from logging.handlers import RotatingFileHandler


def configure(base, config):
    log_dir = os.path.join(base, "logs")
    os.makedirs(log_dir, exist_ok=True)
    path = os.path.join(log_dir, "lm-chat.log")
    handler = RotatingFileHandler(
        path,
        maxBytes=max(65536, int(config.get("log_max_bytes", 1048576))),
        backupCount=max(1, min(10, int(config.get("log_backup_count", 3)))),
        encoding="utf-8"
    )
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    logger = logging.getLogger("lmchat")
    logger.setLevel(logging.INFO)
    logger.handlers.clear()
    logger.addHandler(handler)
    logger.propagate = False
    return logger
