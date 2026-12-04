"""
Integration tests 
Runs against the deployed Azure Function App. Set API_URL to override
the default endpointgit.
"""

import pytest
import requests
import os
import uuid

BASE_URL = os.getenv(
    "API_URL",
    "https://group2space-c4awandmgse8ddgv.northcentralus-01.azurewebsites.net/api"
)

# Header used in development mode so we do not need Azure SWA auth for tests.
# Requires ALLOW_DEV_AUTH=1 on the Function App.
DEV_USER_HEADERS = {"x-dev-user": "test-user-" + uuid.uuid4().hex[:8]}


# Rooms API tests

@pytest.mark.skip(reason="Waiting on rooms table to be seeded")
def test_list_rooms_returns_array():
    """GET /api/rooms should return a list of rooms."""
    response = requests.get(f"{BASE_URL}/rooms")
    assert response.status_code == 200
    data = response.json()
    assert isinstance(data, list)


@pytest.mark.skip(reason="Waiting on rooms table to be seeded")
def test_list_rooms_filters_by_building():
    """GET /api/rooms?building=ESJ should only return ESJ rooms."""
    response = requests.get(f"{BASE_URL}/rooms?building=ESJ")
    assert response.status_code == 200
    for room in response.json():
        assert room["building"] == "ESJ"


@pytest.mark.skip(reason="Waiting on rooms table to be seeded")
def test_list_rooms_filters_by_capacity():
    """GET /api/rooms?capacity=6 should only return rooms with 6+ seats."""
    response = requests.get(f"{BASE_URL}/rooms?capacity=6")
    assert response.status_code == 200
    for room in response.json():
        assert room["capacity"] >= 6


# Hold and reservation flow tests

@pytest.mark.skip(reason="Waiting on dev auth and seeded rooms")
def test_create_hold_returns_held_status():
    """POST /api/holds should return a reservation in HELD status with a hold expiry."""
    booking = {
        "room_id": 1,
        "start": "2026-12-15T10:00:00Z",
        "end": "2026-12-15T11:00:00Z"
    }
    response = requests.post(f"{BASE_URL}/holds", json=booking, headers=DEV_USER_HEADERS)
    assert response.status_code == 201
    data = response.json()
    assert data["status"] == "HELD"
    assert "reservation_id" in data
    assert "hold_expires_at" in data


@pytest.mark.skip(reason="Waiting on dev auth and seeded rooms")
def test_cannot_double_hold_same_room_and_time():
    """Two holds for the same room and overlapping time: only one succeeds, second returns 409."""
    booking = {
        "room_id": 1,
        "start": "2026-12-15T14:00:00Z",
        "end": "2026-12-15T15:00:00Z"
    }
    r1 = requests.post(f"{BASE_URL}/holds", json=booking, headers=DEV_USER_HEADERS)
    assert r1.status_code == 201

    second_user = {"x-dev-user": "test-user-" + uuid.uuid4().hex[:8]}
    r2 = requests.post(f"{BASE_URL}/holds", json=booking, headers=second_user)
    assert r2.status_code == 409


@pytest.mark.skip(reason="Waiting on dev auth")
def test_confirm_moves_hold_to_pending():
    """POST /api/reservations/{id}/confirm should move HELD to PENDING."""
    booking = {
        "room_id": 1,
        "start": "2026-12-16T10:00:00Z",
        "end": "2026-12-16T11:00:00Z"
    }
    hold = requests.post(f"{BASE_URL}/holds", json=booking, headers=DEV_USER_HEADERS).json()
    reservation_id = hold["reservation_id"]

    response = requests.post(
        f"{BASE_URL}/reservations/{reservation_id}/confirm",
        headers=DEV_USER_HEADERS
    )
    assert response.status_code == 202
    data = response.json()
    assert data["status"] == "PENDING"


@pytest.mark.skip(reason="Waiting on dev auth")
def test_cancel_removes_reservation():
    """POST /api/reservations/{id}/cancel should set status to CANCELLED."""
    booking = {
        "room_id": 1,
        "start": "2026-12-17T10:00:00Z",
        "end": "2026-12-17T11:00:00Z"
    }
    hold = requests.post(f"{BASE_URL}/holds", json=booking, headers=DEV_USER_HEADERS).json()
    reservation_id = hold["reservation_id"]

    response = requests.post(
        f"{BASE_URL}/reservations/{reservation_id}/cancel",
        headers=DEV_USER_HEADERS
    )
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "CANCELLED"


@pytest.mark.skip(reason="Waiting on dev auth")
def test_my_reservations_returns_users_bookings():
    """GET /api/me/reservations should list bookings for the authenticated user."""
    response = requests.get(f"{BASE_URL}/me/reservations", headers=DEV_USER_HEADERS)
    assert response.status_code == 200
    assert isinstance(response.json(), list)


@pytest.mark.skip(reason="Waiting on dev auth")
def test_cannot_book_in_the_past():
    """A hold with a start time in the past should be rejected."""
    booking = {
        "room_id": 1,
        "start": "2020-01-01T10:00:00Z",
        "end": "2020-01-01T11:00:00Z"
    }
    response = requests.post(f"{BASE_URL}/holds", json=booking, headers=DEV_USER_HEADERS)
    assert response.status_code == 400


@pytest.mark.skip(reason="Waiting on dev auth")
def test_end_time_after_start_time():
    """A hold where end is earlier than start should be rejected."""
    booking = {
        "room_id": 1,
        "start": "2026-12-15T11:00:00Z",
        "end": "2026-12-15T10:00:00Z"
    }
    response = requests.post(f"{BASE_URL}/holds", json=booking, headers=DEV_USER_HEADERS)
    assert response.status_code == 400
