"""
Integration tests 
Runs against the deployed Azure Function App. Set API_URL to override
the default endpoint.
"""

import pytest
import requests
import os

BASE_URL = os.getenv(
    "API_URL",
    "https://group2space-c4awandmgse8ddgv.northcentralus-01.azurewebsites.net/api"
)

# Counter API tests (addOne, getCount)

def test_get_count_returns_valid_response():
    """GET /api/getCount should return a count and apiVersion."""
    response = requests.get(f"{BASE_URL}/getCount")
    assert response.status_code == 200
    data = response.json()
    assert "count" in data
    assert "apiVersion" in data
    assert isinstance(data["count"], int)


def test_add_one_increases_count():
    """POST /api/addOne should increase the count by exactly 1."""
    before = requests.get(f"{BASE_URL}/getCount").json()["count"]
    response = requests.post(f"{BASE_URL}/addOne")
    assert response.status_code == 200
    after = response.json()["count"]
    assert after == before + 1



# Reservation API tests - Skipped until the reservation endpoint ships.

@pytest.mark.skip(reason="Waiting on backend endpoint")
def test_create_reservation_success():
    """A valid reservation request should return 201 and a reservation ID."""
    booking = {
        "room_id": "ESJ-1215",
        "start_time": "2026-12-15T10:00:00",
        "end_time": "2026-12-15T11:00:00",
        "user_id": "test-user-1"
    }
    response = requests.post(f"{BASE_URL}/reservations", json=booking)
    assert response.status_code == 201
    assert "reservation_id" in response.json()


@pytest.mark.skip(reason="Waiting on backend endpoint")
def test_cannot_double_book_same_room():
    """Two users booking the same room at the same time: only one succeeds."""
    booking = {
        "room_id": "ESJ-1215",
        "start_time": "2026-12-15T14:00:00",
        "end_time": "2026-12-15T15:00:00",
        "user_id": "test-user-1"
    }
    r1 = requests.post(f"{BASE_URL}/reservations", json=booking)
    assert r1.status_code == 201
    r2 = requests.post(f"{BASE_URL}/reservations", json={**booking, "user_id": "test-user-2"})
    assert r2.status_code == 409


@pytest.mark.skip(reason="Waiting on backend endpoint")
def test_blackout_window_releases_room():
    """If a reservation is not confirmed within 2 minutes, the room becomes bookable again."""
    pass


@pytest.mark.skip(reason="Waiting on backend endpoint")
def test_cannot_book_in_the_past():
    """A reservation with a start time in the past should be rejected."""
    booking = {
        "room_id": "ESJ-1215",
        "start_time": "2020-01-01T10:00:00",
        "end_time": "2020-01-01T11:00:00",
        "user_id": "test-user-1"
    }
    response = requests.post(f"{BASE_URL}/reservations", json=booking)
    assert response.status_code == 400


@pytest.mark.skip(reason="Waiting on backend endpoint")
def test_end_time_after_start_time():
    """A reservation where end_time is earlier than start_time should be rejected."""
    booking = {
        "room_id": "ESJ-1215",
        "start_time": "2026-12-15T11:00:00",
        "end_time": "2026-12-15T10:00:00",
        "user_id": "test-user-1"
    }
    response = requests.post(f"{BASE_URL}/reservations", json=booking)
    assert response.status_code == 400