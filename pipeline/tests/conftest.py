import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
PIPELINE = os.path.dirname(HERE)
for path in (PIPELINE, HERE):  # pipeline modules (pull_partd, pull_geo, build_data) and fake_cms
    if path not in sys.path:
        sys.path.insert(0, path)

from fake_cms import FakeCMS  # noqa: E402


@pytest.fixture
def cms():
    """A fake data.cms.gov API on a free local port; stopped (hanging requests released) after the test."""
    with FakeCMS() as server:
        yield server
