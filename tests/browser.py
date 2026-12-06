"""Run against a served studio with Python Playwright and its Chromium browser."""
import argparse
import json
import os
from zipfile import ZipFile
from pathlib import Path
from struct import unpack_from
from zlib import crc32

from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument("url", nargs="?", default="http://127.0.0.1:4173/")
args = parser.parse_args()

# Physical repeats follow the known construction and scale of the library fabrics.
expected_mm = {
    "regimental": (180 * 140 / 900, 135 * 140 / 900),
    "foulard": (90 * 125 / 900, 108 * 125 / 900),
    "pindot": (60 * 135 / 900, 90 * 135 / 900),
}

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
    page = browser.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(args.url)
    metrics = page.evaluate(Path(__file__).with_name("detail-check.js").read_text())
    assert metrics["inputTeal"] > .008 and .55 * metrics["inputTeal"] < metrics["teal"] < .07, metrics
    assert metrics["aligned"] >= 3, metrics
    assert abs(metrics["repeatY"] - 14.06) < .65, metrics
    assert "spacing estimated" in metrics["retained"] and abs(metrics["secondRow"] - 28) < 2, metrics
    assert metrics["tileWidth"] >= 100 and metrics["flat"] == 1 and metrics["coverage"] >= .8, metrics
    for name, (horizontal, vertical) in expected_mm.items():
        page.locator(f'[data-sample="{name}"]').click()
        with page.expect_download() as download:
            page.get_by_role("button", name="Download maker files").click()
        with ZipFile(download.value.path()) as pack:
            spec = json.loads(pack.read("maker-brief.json"))
            assert spec["lengthMm"] == 1450
            assert abs(spec["repeatA"][0] - horizontal) < horizontal * 0.045
            assert abs(spec["repeatB"][1] - vertical) < vertical * 0.045
            proof = pack.read("full-tie.png")
            assert unpack_from(">II", proof, 16) == (945, 17126)
            pos, density = 8, None
            while pos < len(proof):
                size = unpack_from(">I", proof, pos)[0]
                tag = proof[pos + 4:pos + 8]
                assert crc32(proof[pos + 4:pos + 8 + size]) == unpack_from(">I", proof, pos + 8 + size)[0]
                if tag == b"pHYs":
                    density = unpack_from(">IIB", proof, pos + 8)
                pos += size + 12
            assert density == (11811, 11811, 1)
            assert set(pack.namelist()) == {
                "full-tie.svg", "full-tie.png", "repeat-tile.png",
                "maker-brief.json", "maker-notes.txt",
            }
        page.locator("#nav-library").click()

    page.set_viewport_size({"width": 390, "height": 844})
    page.locator('[data-sample="pindot"]').click()
    page.locator("#width").select_option("90")
    page.get_by_role("button", name="Full length").click()
    assert page.locator("#tie-size").inner_text() == "145 × 9 cm"
    assert page.evaluate("document.documentElement.scrollWidth") == 390
    page.get_by_role("button", name="Compare", exact=True).click()
    assert page.locator("#comparison").is_visible()
    assert page.locator("#detail-before").bounding_box()["width"] > 90
    assert not errors, errors
    browser.close()
    print("Calibrated repeats, low-resolution detail, 300 ppi PNGs and the mobile comparison view passed.")
