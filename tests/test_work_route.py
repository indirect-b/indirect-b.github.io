from pathlib import Path
import re
import unittest
from urllib.parse import urljoin

ROOT = Path(__file__).resolve().parents[1]
SITE = "https://indirect-b.is-a.dev"


class WorkRouteTest(unittest.TestCase):
    def test_work_entrypoints_load_the_spa_with_root_assets(self):
        routes = {
            "/work": (ROOT / "work.html", "./"),
            "/work/": (ROOT / "work" / "index.html", "../"),
        }

        for route, (page_path, expected_base) in routes.items():
            with self.subTest(route=route):
                self.assertTrue(page_path.is_file(), f"missing static entrypoint for {route}")
                html = page_path.read_text(encoding="utf-8")
                self.assertRegex(html, rf'<base href="{re.escape(expected_base)}">')
                self.assertIn('window._CACHE_="1780406240914"', html)
                self.assertIn('https://indirect-b.is-a.dev/work', html)

                app_url = urljoin(SITE + route, expected_base + "assets/js/app.1780406240914.js")
                self.assertEqual(app_url, SITE + "/assets/js/app.1780406240914.js")


if __name__ == "__main__":
    unittest.main()
