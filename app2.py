"""Backward-compatible entry point.

The original ``app2.py`` returned a fixed ``[1, 2, 3]`` list and was only a
browser-opening demo.  The real application now lives in :mod:`app`; this file
stays as a thin alias for anyone who still starts the project with
``python app2.py``.
"""

from __future__ import annotations

import os

from app import app


if __name__ == "__main__":
    app.run(
        host="0.0.0.0",
        port=int(os.environ.get("PORT", "5050")),
        debug=os.environ.get("FLASK_DEBUG") == "1",
    )
