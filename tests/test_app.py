"""Comprehensive unit and integration tests for Lost & Found Detective."""
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

import backend.main as main_mod


class LostFoundTestCase(unittest.TestCase):
    """Test suite covering matching logic, security controls, and full recovery flow."""

    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        tmp_path = Path(self.tmpdir.name)
        self.orig_db = main_mod.DB
        self.orig_uploads = main_mod.UPLOADS
        self.orig_client = main_mod.client

        main_mod.DB = tmp_path / "test_lostfound.db"
        main_mod.UPLOADS = tmp_path / "uploads"
        main_mod.UPLOADS.mkdir(parents=True, exist_ok=True)
        main_mod.client = None  # deterministic offline mode by default
        main_mod.rate_limiter.clear()
        main_mod.init_db()

        self.client = TestClient(main_mod.app)

    def tearDown(self) -> None:
        main_mod.DB = self.orig_db
        main_mod.UPLOADS = self.orig_uploads
        main_mod.client = self.orig_client
        self.tmpdir.cleanup()

    def _report_payload(self, **overrides):
        data = {
            "title": "Matte black leather wallet",
            "description": "Black bifold wallet with metro card inside",
            "category": "wallet",
            "location": "Central Library",
            "happened_at": "2026-12-10T10:00:00",
            "contact": "owner@example.com",
            "secret_details": "",
        }
        data.update(overrides)
        return data

    def test_health_and_security_headers(self):
        res = self.client.get("/health")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), {"ok": True, "ai_enabled": False})
        self.assertEqual(res.headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(res.headers.get("X-Frame-Options"), "DENY")
        self.assertIn("Content-Security-Policy", res.headers)
        self.assertIn("Referrer-Policy", res.headers)

    def test_cors_blocks_unlisted_origin(self):
        res = self.client.options(
            "/health",
            headers={
                "Origin": "https://evil.example.com",
                "Access-Control-Request-Method": "GET",
            },
        )
        self.assertNotEqual(res.headers.get("access-control-allow-origin"), "*")
        self.assertNotEqual(
            res.headers.get("access-control-allow-origin"), "https://evil.example.com"
        )

    def test_similarity_and_distance_helpers(self):
        self.assertEqual(main_mod.similarity("", "black wallet"), 0.0)
        self.assertGreater(
            main_mod.similarity("black leather wallet", "black wallet leather"),
            0.9,
        )
        a = {"lat": 17.385, "lng": 78.4867}
        b = {"lat": 17.385, "lng": 78.4867}
        self.assertAlmostEqual(main_mod.distance_km(a, b), 0.0, places=5)
        self.assertIsNone(main_mod.distance_km({"lat": None, "lng": None}, b))

    def test_temporal_guard_rejects_found_before_lost(self):
        lost = {
            "title": "Blue backpack",
            "description": "Navy bag",
            "tags": "",
            "category": "bag",
            "location": "Main Gate",
            "happened_at": "2026-12-10T15:00:00",
            "lat": None,
            "lng": None,
        }
        found = {
            **lost,
            "happened_at": "2026-12-10T10:00:00",  # 5 hours before lost
        }
        val, _ = main_mod.score(lost, found)
        self.assertEqual(val, 0.0)

    def test_report_validation_rejects_bad_kind_and_category(self):
        res = self.client.post("/items/stolen", data=self._report_payload())
        self.assertEqual(res.status_code, 404)

        res = self.client.post(
            "/items/lost",
            data=self._report_payload(category="spaceship"),
        )
        self.assertEqual(res.status_code, 400)

    def test_image_upload_reencodes_and_rejects_invalid_image(self):
        bad = self.client.post(
            "/items/lost",
            data=self._report_payload(),
            files={"image": ("bad.jpg", b"not-an-image", "image/jpeg")},
        )
        self.assertEqual(bad.status_code, 400)

        buf = io.BytesIO()
        Image.new("RGB", (64, 64), color=(120, 40, 200)).save(buf, format="PNG")
        buf.seek(0)
        good = self.client.post(
            "/items/lost",
            data=self._report_payload(),
            files={"image": ("photo.png", buf.getvalue(), "image/png")},
        )
        self.assertEqual(good.status_code, 201)
        saved_files = list(main_mod.UPLOADS.glob("*.jpg"))
        self.assertEqual(len(saved_files), 1)

    def test_auth_blocks_wrong_token(self):
        created = self.client.post("/items/lost", data=self._report_payload()).json()
        res = self.client.get(
            f"/items/{created['id']}",
            headers={"x-token": "wrong-token"},
        )
        self.assertEqual(res.status_code, 403)

    def test_full_match_review_and_handover_lifecycle(self):
        lost = self.client.post(
            "/items/lost",
            data=self._report_payload(
                lat="17.3850",
                lng="78.4867",
            ),
        ).json()
        found = self.client.post(
            "/items/found",
            data=self._report_payload(
                title="Black leather wallet",
                description="Found near reading hall",
                contact="finder@example.com",
                secret_details="Contains silver metro card #4412",
                happened_at="2026-12-10T11:00:00",
                lat="17.3851",
                lng="78.4868",
            ),
        ).json()
        self.assertEqual(found["new_matches"], 1)

        # Claimant dashboard must never leak finder's secret or contact before verification.
        lost_dash = self.client.get(
            f"/items/{lost['id']}",
            headers={"x-token": lost["token"]},
        ).json()
        self.assertEqual(len(lost_dash["matches"]), 1)
        match_id = lost_dash["matches"][0]["id"]
        self.assertNotIn("reason", lost_dash["matches"][0])
        self.assertNotIn("4412", json.dumps(lost_dash))

        # Request verification questions (falls back to 3 default questions when AI disabled).
        q_res = self.client.post(
            f"/matches/{match_id}/questions",
            headers={"x-token": lost["token"]},
        )
        self.assertEqual(q_res.status_code, 200)
        self.assertEqual(len(q_res.json()["questions"]), 3)

        # Submit answers -> routes to finder 'review' when AI is offline.
        a_res = self.client.post(
            f"/matches/{match_id}/answers",
            headers={"x-token": lost["token"]},
            json={"answers": ["Scratch on corner", "Silver metro card", "Wildcraft"]},
        )
        self.assertEqual(a_res.status_code, 200)
        self.assertEqual(a_res.json()["status"], "review")

        # Finder approves the claim.
        r_res = self.client.post(
            f"/matches/{match_id}/review?accept=true",
            headers={"x-token": found["token"]},
        )
        self.assertEqual(r_res.status_code, 200)
        self.assertEqual(r_res.json()["status"], "verified")

        # Claimant receives 6-digit code in notifications.
        lost_dash_after = self.client.get(
            f"/items/{lost['id']}",
            headers={"x-token": lost["token"]},
        ).json()
        note_text = lost_dash_after["notifications"][0]["message"]
        code = [tok for tok in note_text.split() if tok.isdigit() and len(tok) == 6][0]

        # Wrong handover code fails with 400.
        bad_handover = self.client.post(
            f"/matches/{match_id}/handover?code=000000",
            headers={"x-token": found["token"]},
        )
        self.assertEqual(bad_handover.status_code, 400)

        # Correct handover code completes recovery.
        ok_handover = self.client.post(
            f"/matches/{match_id}/handover?code={code}",
            headers={"x-token": found["token"]},
        )
        self.assertEqual(ok_handover.status_code, 200)
        self.assertEqual(ok_handover.json()["status"], "returned")

        # Double handover is rejected.
        dup_handover = self.client.post(
            f"/matches/{match_id}/handover?code={code}",
            headers={"x-token": found["token"]},
        )
        self.assertEqual(dup_handover.status_code, 409)

    def test_ai_auto_verification_and_double_claim_prevention(self):
        lost = self.client.post("/items/lost", data=self._report_payload()).json()
        found = self.client.post(
            "/items/found",
            data=self._report_payload(happened_at="2026-12-10T10:30:00"),
        ).json()
        match_id = self.client.get(
            f"/items/{lost['id']}",
            headers={"x-token": lost["token"]},
        ).json()["matches"][0]["id"]

        self.client.post(
            f"/matches/{match_id}/questions",
            headers={"x-token": lost["token"]},
        )

        with patch.object(
            main_mod,
            "ask_ai",
            return_value={"confidence": 92, "verifiable": True},
        ):
            res = self.client.post(
                f"/matches/{match_id}/answers",
                headers={"x-token": lost["token"]},
                json={"answers": ["Scratch", "Metro card", "Brand X"]},
            )
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json()["status"], "verified")

        # Second claim on same already-reserved match must fail with 409.
        res2 = self.client.post(
            f"/matches/{match_id}/answers",
            headers={"x-token": lost["token"]},
            json={"answers": ["Scratch", "Metro card", "Brand X"]},
        )
        self.assertEqual(res2.status_code, 409)


if __name__ == "__main__":
    unittest.main()
