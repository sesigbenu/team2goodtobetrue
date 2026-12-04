"""Smart Space Go API (Azure Functions, Python v2 programming model)."""
import base64
import json
import logging
import os
import uuid
from datetime import timedelta

import azure.functions as func
import pyodbc
from azure.storage.queue import QueueClient, TextBase64EncodePolicy

from db import ACTIVE_SLOT, get_conn, rows_to_dicts
from timeutil import ValidationError, iso, parse_iso, slots_for, utcnow, validate_window

app = func.FunctionApp(http_auth_level=func.AuthLevel.ANONYMOUS)

HOLD_SECONDS = int(os.environ.get("HOLD_SECONDS", "120"))  # the 2-minute blackout window


# ---------------------------------------------------------------- helpers
class ApiError(Exception):
    def __init__(self, status: int, message: str):
        self.status, self.message = status, message


def respond(body, status: int = 200) -> func.HttpResponse:
    return func.HttpResponse(json.dumps(body), status_code=status, mimetype="application/json")


def current_user(req: func.HttpRequest) -> dict:
    """Identity comes from Azure Static Web Apps' built-in auth (x-ms-client-principal)."""
    header = req.headers.get("x-ms-client-principal")
    if header:
        principal = json.loads(base64.b64decode(header))
        return {
            "user_id": principal["userId"],
            "email": principal.get("userDetails"),
            "display_name": principal.get("userDetails"),
        }
    if os.environ.get("ALLOW_DEV_AUTH") == "1" and req.headers.get("x-dev-user"):
        dev = req.headers["x-dev-user"]
        return {"user_id": dev, "email": f"{dev}@example.edu", "display_name": dev}
    raise ApiError(401, "Sign in to continue.")


def handle(fn):
    """Turn ApiError / ValidationError into clean JSON responses."""
    def wrapper(req: func.HttpRequest) -> func.HttpResponse:
        try:
            return fn(req)
        except ApiError as e:
            return respond({"error": e.message}, e.status)
        except ValidationError as e:
            return respond({"error": str(e)}, 400)
        except Exception:
            logging.exception("Unhandled error")
            return respond({"error": "Something went wrong. Try again."}, 500)
    wrapper.__name__ = fn.__name__
    return wrapper


def release_expired_holds(cur, room_id: int) -> None:
    """Free the slots of any HELD reservation whose blackout window ran out."""
    cur.execute(
        """DELETE s FROM room_slots s
           JOIN reservations r ON r.reservation_id = s.reservation_id
           WHERE s.room_id = ? AND r.status = 'HELD' AND r.hold_expires_at < SYSUTCDATETIME()""",
        room_id,
    )
    cur.execute(
        """UPDATE reservations SET status = 'EXPIRED', updated_at = SYSUTCDATETIME()
           WHERE room_id = ? AND status = 'HELD' AND hold_expires_at < SYSUTCDATETIME()""",
        room_id,
    )


def queue_client() -> QueueClient:
    return QueueClient.from_connection_string(
        os.environ["STORAGE_CONNECTION_STRING"],
        os.environ.get("QUEUE_NAME", "reservation-jobs"),
        message_encode_policy=TextBase64EncodePolicy(),
    )


def reservation_view(row: dict) -> dict:
    return {
        "reservation_id": str(row["reservation_id"]),
        "room_id": row["room_id"],
        "building": row.get("building"),
        "room_number": row.get("room_number"),
        "start": iso(row["start_time"]),
        "end": iso(row["end_time"]),
        "status": row["status"],
        "hold_expires_at": iso(row.get("hold_expires_at")),
        "external_confirmation": row.get("external_confirmation"),
        "failure_reason": row.get("failure_reason"),
    }


# ---------------------------------------------------------------- rooms
@app.route(route="rooms", methods=["GET"])
@handle
def list_rooms(req: func.HttpRequest) -> func.HttpResponse:
    """Filter by building, min capacity, room type and (optionally) a free time window."""
    where, params = ["1=1"], []
    if req.params.get("building"):
        where.append("rm.building = ?")
        params.append(req.params["building"])
    if req.params.get("capacity"):
        where.append("rm.capacity >= ?")
        params.append(int(req.params["capacity"]))
    if req.params.get("type"):
        where.append("rm.room_type = ?")
        params.append(req.params["type"])
    if req.params.get("start") and req.params.get("end"):
        start, end = parse_iso(req.params["start"]), parse_iso(req.params["end"])
        validate_window(start, end)
        where.append(f"""NOT EXISTS (
            SELECT 1 FROM room_slots s
            LEFT JOIN reservations r ON r.reservation_id = s.reservation_id
            WHERE s.room_id = rm.room_id AND s.slot_start >= ? AND s.slot_start < ?
              AND {ACTIVE_SLOT})""")
        params += [start, end]

    with get_conn() as conn:
        cur = conn.cursor()
        cur.execute(
            f"""SELECT rm.room_id, rm.building, rm.room_number, rm.room_type, rm.capacity,
                       rm.description, rm.image_blob, rm.guidelines_blob
                FROM rooms rm WHERE {' AND '.join(where)}
                ORDER BY rm.building, rm.room_number""",
            params,
        )
        return respond(rows_to_dicts(cur))


@app.route(route="rooms/{room_id:int}/availability", methods=["GET"])
@handle
def room_availability(req: func.HttpRequest) -> func.HttpResponse:
    """Time table for one room: every busy 30-minute slot in [start, end)."""
    room_id = int(req.route_params["room_id"])
    start = parse_iso(req.params.get("start", ""))
    end = parse_iso(req.params.get("end", ""))
    if end <= start or end - start > timedelta(days=14):
        raise ValidationError("Choose a window of 14 days or less.")

    with get_conn() as conn:
        cur = conn.cursor()
        cur.execute("SELECT 1 FROM rooms WHERE room_id = ?", room_id)
        if not cur.fetchone():
            raise ApiError(404, "Room not found.")
        cur.execute(
            f"""SELECT s.slot_start, s.source, r.status
                FROM room_slots s
                LEFT JOIN reservations r ON r.reservation_id = s.reservation_id
                WHERE s.room_id = ? AND s.slot_start >= ? AND s.slot_start < ?
                  AND {ACTIVE_SLOT}
                ORDER BY s.slot_start""",
            room_id, start, end,
        )
        busy = [
            {"slot_start": iso(r.slot_start), "source": r.source, "status": r.status}
            for r in cur.fetchall()
        ]
    return respond({"room_id": room_id, "busy": busy})


# ---------------------------------------------------------------- holds & reservations
@app.route(route="holds", methods=["POST"])
@handle
def create_hold(req: func.HttpRequest) -> func.HttpResponse:
    """Start the blackout window: claim every slot in the range or fail with 409."""
    user = current_user(req)
    body = req.get_json()
    room_id = int(body["room_id"])
    start, end = parse_iso(body.get("start")), parse_iso(body.get("end"))
    validate_window(start, end)

    reservation_id = str(uuid.uuid4())
    expires = utcnow() + timedelta(seconds=HOLD_SECONDS)

    try:
        with get_conn() as conn:
            cur = conn.cursor()
            cur.execute("SELECT 1 FROM rooms WHERE room_id = ?", room_id)
            if not cur.fetchone():
                raise ApiError(404, "Room not found.")

            cur.execute(
                """IF NOT EXISTS (SELECT 1 FROM users WHERE user_id = ?)
                       INSERT INTO users (user_id, email, display_name) VALUES (?, ?, ?)""",
                user["user_id"], user["user_id"], user["email"], user["display_name"],
            )
            release_expired_holds(cur, room_id)
            cur.execute(
                """INSERT INTO reservations
                       (reservation_id, room_id, user_id, start_time, end_time, status, hold_expires_at)
                   VALUES (?, ?, ?, ?, ?, 'HELD', ?)""",
                reservation_id, room_id, user["user_id"], start, end, expires,
            )
            # The PRIMARY KEY on (room_id, slot_start) is the actual conflict guard:
            # if any slot is taken, this raises IntegrityError and the whole thing rolls back.
            cur.executemany(
                "INSERT INTO room_slots (room_id, slot_start, reservation_id) VALUES (?, ?, ?)",
                [(room_id, s, reservation_id) for s in slots_for(start, end)],
            )
    except pyodbc.IntegrityError:
        raise ApiError(409, "That room was just booked for part of this time. Pick another slot.")

    return respond(
        {"reservation_id": reservation_id, "status": "HELD",
         "hold_expires_at": iso(expires), "hold_seconds": HOLD_SECONDS},
        201,
    )


@app.route(route="reservations/{reservation_id}/confirm", methods=["POST"])
@handle
def confirm_reservation(req: func.HttpRequest) -> func.HttpResponse:
    """HELD -> PENDING (only inside the window), then queue the Playwright booking job."""
    user = current_user(req)
    reservation_id = req.route_params["reservation_id"]

    with get_conn() as conn:
        cur = conn.cursor()
        cur.execute(
            """UPDATE reservations
               SET status = 'PENDING', hold_expires_at = NULL, updated_at = SYSUTCDATETIME()
               OUTPUT inserted.room_id, inserted.start_time, inserted.end_time
               WHERE reservation_id = ? AND user_id = ? AND status = 'HELD'
                 AND hold_expires_at >= SYSUTCDATETIME()""",
            reservation_id, user["user_id"],
        )
        row = cur.fetchone()
        if not row:
            raise ApiError(410, "This hold expired. Pick the time again to keep going.")

        job = {
            "reservation_id": reservation_id,
            "room_id": row.room_id,
            "start": iso(row.start_time),
            "end": iso(row.end_time),
            "user_id": user["user_id"],
        }
        # Enqueue before the commit: if the queue is down we roll back and the user can retry.
        queue_client().send_message(json.dumps(job))

    return respond({"reservation_id": reservation_id, "status": "PENDING"}, 202)


@app.route(route="reservations/{reservation_id}/cancel", methods=["POST"])
@handle
def cancel_reservation(req: func.HttpRequest) -> func.HttpResponse:
    user = current_user(req)
    reservation_id = req.route_params["reservation_id"]

    with get_conn() as conn:
        cur = conn.cursor()
        cur.execute(
            """UPDATE reservations SET status = 'CANCELLED', updated_at = SYSUTCDATETIME()
               WHERE reservation_id = ? AND user_id = ?
                 AND status IN ('HELD','PENDING','CONFIRMED')""",
            reservation_id, user["user_id"],
        )
        if cur.rowcount == 0:
            raise ApiError(404, "No active reservation found to cancel.")
        cur.execute("DELETE FROM room_slots WHERE reservation_id = ?", reservation_id)
    # TODO: for CONFIRMED bookings, also queue a cancel job so the UMD portal is updated.
    return respond({"reservation_id": reservation_id, "status": "CANCELLED"})


@app.route(route="me/reservations", methods=["GET"])
@handle
def my_reservations(req: func.HttpRequest) -> func.HttpResponse:
    user = current_user(req)
    with get_conn() as conn:
        cur = conn.cursor()
        cur.execute(
            """SELECT r.reservation_id, r.room_id, rm.building, rm.room_number,
                      r.start_time, r.end_time, r.status, r.hold_expires_at,
                      r.external_confirmation, r.failure_reason
               FROM reservations r JOIN rooms rm ON rm.room_id = r.room_id
               WHERE r.user_id = ? AND r.status IN ('HELD','PENDING','CONFIRMED','FAILED')
               ORDER BY r.start_time DESC""",
            user["user_id"],
        )
        return respond([reservation_view(r) for r in rows_to_dicts(cur)])