
from availability import check_availability
from datetime import datetime, timedelta
import json


def search_rooms(date, start_time, end_time, capacity):

    requested_start = datetime.fromisoformat(
        f"{date} {start_time}"
    )

    requested_end = datetime.fromisoformat(
        f"{date} {end_time}"
    )

    if requested_end <= requested_start:
        raise ValueError("End time must be after start time.")

    for time in [requested_start, requested_end]:
        if time.minute not in [0, 30] or time.second:
            raise ValueError("Use 30-minute time intervals.")

    if capacity < 1:
        raise ValueError("Capacity must be at least 1.")

    data = check_availability(date=date)

    # Check whether the requested date was retrieved
    retrieved_dates = set(data["retrieved_dates"])

    # Generate required 30-minute intervals
    required_slots = set()
    current_time = requested_start

    while current_time < requested_end:

        required_slots.add(current_time)
        current_time += timedelta(minutes=30)

    # Group available slots by room
    rooms = {}

    for slot in data["available_slots"]:

        if slot["date"] != date:
            continue

        if slot["capacity"] is None:
            continue

        if slot["capacity"] < capacity:
            continue

        room_id = slot["room_id"]

        if room_id not in rooms:

            rooms[room_id] = {
                "room_name": slot["room_name"],
                "capacity": slot["capacity"],
                "slots": set()
            }

        rooms[room_id]["slots"].add(
            datetime.fromisoformat(slot["start"])
        )

    # Find rooms available for the entire duration
    matching_rooms = []

    for room_id, room in rooms.items():

        if required_slots.issubset(room["slots"]):

            matching_rooms.append({
                "room_id": room_id,
                "room_name": room["room_name"],
                "capacity": room["capacity"],
                "date": date,
                "start_time": start_time,
                "end_time": end_time
            })

    return {
        "success": True,
        "location": "McKeldin Library",
        "date": date,
        "start_time": start_time,
        "end_time": end_time,
        "minimum_capacity": capacity,
        "date_has_available_slots": date in retrieved_dates,
        "total_matching_rooms": len(matching_rooms),
        "matching_rooms": matching_rooms
    }


if __name__ == "__main__":

    result = search_rooms(
        date="2026-12-08",
        start_time="14:00",
        end_time="16:00",
        capacity=2
    )

    print(json.dumps(result, indent=4))
